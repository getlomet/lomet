// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Chawin Sumitra

// ESLint rule: only src/memory/visible.ts may produce an AiVisibleFact
// (docs/memory-design.md section 4). The brand is a property keyed by a
// unique symbol that visible.ts never exports, so outside that file a value
// of the type can only be claimed, never built. The rule finds every way to
// claim one that TypeScript accepts without an `any`:
//
// - a type assertion (`as`, `<T>`) whose source is not already assignable
//   to its target (so `as const` and widening are fine);
// - a type guard (`is`, `asserts ... is`) on a parameter that does not
//   already hold the brand;
// - a function overload or `declare function` whose declared return type
//   holds the brand (the body is checked against the implementation only);
// - a `declare` variable, or a variable or class field with a definite
//   assignment (`!:`), whose declared type holds the brand.
//
// "Holds the brand" uses the type checker, so it does not matter how the
// type is spelled: an alias, an interface, Readonly<>, an import() type,
// Parameters<>, or nested in a property, index signature, type argument
// (Promise<>, Map<>) or function return type, down to MAX_DEPTH. Needs
// typed linting.

import ts from "typescript";

const BRAND_PREFIX = "__@aiVisibleBrand@";
// Deep enough for { page: { facts: readonly AiVisibleFact[] } }; bounded so
// recursive types end.
const MAX_DEPTH = 6;

const MESSAGE =
  "Only src/memory/visible.ts may produce an AiVisibleFact (docs/memory-design.md section 4).";

function isBrandKey(symbol) {
  return String(symbol.escapedName).startsWith(BRAND_PREFIX);
}

/** Types one level inside `type`: members, index types, type arguments, returns. */
function innerTypes(checker, type) {
  const inner = [];
  for (const property of type.getProperties()) inner.push(checker.getTypeOfSymbol(property));
  for (const info of checker.getIndexInfosOfType(type)) inner.push(info.type);
  if (type.flags & ts.TypeFlags.Object && type.objectFlags & ts.ObjectFlags.Reference) {
    inner.push(...checker.getTypeArguments(type));
  }
  if (type.aliasTypeArguments !== undefined) inner.push(...type.aliasTypeArguments);
  for (const signature of type.getCallSignatures()) inner.push(signature.getReturnType());
  return inner;
}

// `seen` keeps the shallowest depth each type was walked at, so a type first
// met near the depth limit is walked again when it turns up higher.
function holdsBrand(checker, type, depth = 0, seen = new Map()) {
  if (depth > MAX_DEPTH) return false;
  const walkedAt = seen.get(type);
  if (walkedAt !== undefined && walkedAt <= depth) return false;
  seen.set(type, depth);
  if (type.isUnionOrIntersection()) {
    return type.types.some((member) => holdsBrand(checker, member, depth, seen));
  }
  if (type.getProperties().some(isBrandKey)) return true;
  return innerTypes(checker, type).some((inner) => holdsBrand(checker, inner, depth + 1, seen));
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: "Ban claiming an AiVisibleFact outside visible.ts." },
    schema: [],
    messages: { forged: MESSAGE },
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    if (services?.program === undefined || services.program === null) {
      throw new Error("lomet/no-forged-ai-visible needs typed linting (parserOptions.project)");
    }
    const checker = services.program.getTypeChecker();
    const tsNode = (node) => services.esTreeNodeToTSNodeMap.get(node);
    const typeOfNode = (typeNode) => checker.getTypeFromTypeNode(tsNode(typeNode));
    const report = (node) => context.report({ node, messageId: "forged" });
    const declaredHoldsBrand = (annotation) =>
      annotation?.typeAnnotation !== undefined &&
      holdsBrand(checker, typeOfNode(annotation.typeAnnotation));

    const checkAssertion = (node) => {
      const target = typeOfNode(node.typeAnnotation);
      if (!holdsBrand(checker, target)) return;
      const source = checker.getTypeAtLocation(tsNode(node.expression));
      if (!checker.isTypeAssignableTo(source, target)) report(node);
    };

    const checkGuard = (node) => {
      const typeNode = node.typeAnnotation?.typeAnnotation;
      if (typeNode === undefined || !holdsBrand(checker, typeOfNode(typeNode))) return;
      // Narrowing a parameter that already holds real AiVisibleFacts is fine.
      const signature = node.parent?.parent;
      const parameter =
        node.parameterName.type === "Identifier"
          ? signature?.params?.find(
              (param) => param.type === "Identifier" && param.name === node.parameterName.name,
            )
          : undefined;
      const parameterType =
        parameter === undefined ? undefined : checker.getTypeAtLocation(tsNode(parameter));
      if (parameterType === undefined || !holdsBrand(checker, parameterType)) report(node);
    };

    const checkBodilessFunction = (node) => {
      if (declaredHoldsBrand(node.returnType)) report(node);
    };

    return {
      TSAsExpression: checkAssertion,
      TSTypeAssertion: checkAssertion,
      TSTypePredicate: checkGuard,
      TSDeclareFunction: checkBodilessFunction,
      TSEmptyBodyFunctionExpression: checkBodilessFunction,
      VariableDeclaration: (node) => {
        for (const declarator of node.declarations) {
          const claimed = node.declare || declarator.definite;
          if (claimed && declaredHoldsBrand(declarator.id.typeAnnotation)) report(declarator);
        }
      },
      PropertyDefinition: (node) => {
        if ((node.declare || node.definite) && declaredHoldsBrand(node.typeAnnotation)) {
          report(node);
        }
      },
    };
  },
};

export default rule;
