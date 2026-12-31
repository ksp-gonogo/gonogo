import ts from "typescript";

/**
 * The parsing half of `styleguide-magnitude-budget.test.ts`: the ways of
 * reading a value's `magnitude` that have no `.magnitude` in them, which the
 * budget's own grep therefore cannot see.
 *
 * It parses rather than greps because `{ magnitude }` is also how a literal is
 * built and a type is written, and only the syntax around it tells those from
 * a read.
 */

export interface MagnitudeReads {
  /** Lines of each read by destructuring, in a declaration, a parameter, a loop or an assignment, and by `["magnitude"]`. */
  named: number[];
  /** Lines of each `Reflect.get(x, "magnitude")`. */
  reflected: number[];
}

const NAME = "magnitude";

function isNamed(name: ts.Node | undefined): boolean {
  if (name === undefined) return false;
  if (ts.isComputedPropertyName(name)) {
    return (
      ts.isStringLiteralLike(name.expression) && name.expression.text === NAME
    );
  }
  return (
    (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
    name.text === NAME
  );
}

/** Whether an object literal is the left of an assignment, or nested in one, and so takes values apart rather than building one. */
function isAssignmentTarget(literal: ts.Node): boolean {
  let node = literal;
  while (
    ts.isObjectLiteralExpression(node.parent) ||
    ts.isArrayLiteralExpression(node.parent) ||
    ts.isParenthesizedExpression(node.parent) ||
    (ts.isPropertyAssignment(node.parent) && node.parent.initializer === node)
  ) {
    node = node.parent;
  }
  const { parent } = node;
  if (ts.isForOfStatement(parent)) return parent.initializer === node;
  return (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.left === node
  );
}

function isNamedRead(node: ts.Node): boolean {
  if (ts.isBindingElement(node)) {
    return (
      ts.isObjectBindingPattern(node.parent) &&
      node.dotDotDotToken === undefined &&
      isNamed(node.propertyName ?? node.name)
    );
  }
  if (ts.isElementAccessExpression(node)) {
    return (
      ts.isStringLiteralLike(node.argumentExpression) &&
      isNamed(node.argumentExpression)
    );
  }
  return (
    (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
    isNamed(node.name) &&
    isAssignmentTarget(node.parent)
  );
}

function isReflectedRead(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.expression.getText() === "Reflect" &&
    node.expression.name.text === "get" &&
    node.arguments.length > 1 &&
    ts.isStringLiteralLike(node.arguments[1]) &&
    isNamed(node.arguments[1])
  );
}

/** Every such read in one source text, by line. */
export function magnitudeReadsIn(
  source: string,
  file = "planted.ts",
): MagnitudeReads {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const reads: MagnitudeReads = { named: [], reflected: [] };
  const lineOf = (node: ts.Node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (isNamedRead(node)) reads.named.push(lineOf(node));
    if (isReflectedRead(node)) reads.reflected.push(lineOf(node));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return reads;
}
