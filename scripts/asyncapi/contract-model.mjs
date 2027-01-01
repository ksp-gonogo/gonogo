// The Sitrep contract, read off its GENERATED TypeScript rather than its C#.
//
// ## Why the TypeScript and not the C#
//
// The C# is the source of truth and this is a projection of it, one step
// downstream. Reading it here would mean a second parser for a second language,
// a `dotnet build` in the job, and a second opinion about what a `[SitrepTopic]`
// means. `mod/codegen.sh` already answers that question, `codegen-check.sh`
// already fails when its output drifts from its input, and the generated files
// are committed. So the emitted contract is the same fact, cheaper to read, and
// already gated.
//
// It also settles the doc-comment rule for free. `RtDocVisitor` carries a `cref`
// as a code-form pointer ONLY when the target is emitted into the SDK and
// degrades every other one to plain prose, so no reader is pointed at something
// they cannot reach. Reading the emitted TSDoc inherits that property; reading
// the C# XMLDoc would have re-opened the decision and got it wrong.
//
// ## Syntactic, deliberately
//
// `ts.createSourceFile` and no `Program`: no type checker, no module resolution,
// no `lib.d.ts` to load. The contract is one self-contained file of interfaces
// and enums, the shapes it uses are enumerable (see `parseTypeNode`), and an
// unrecognised one THROWS rather than degrading to a permissive schema. A
// checker would have made an unknown shape resolve to something plausible, which
// is the failure mode that matters here: a schema that says `object` about a
// field nobody understood reads exactly like a schema that understood it.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import ts from "typescript";

/**
 * One declaration's TSDoc, as the markdown the generator will carry into a
 * `description`.
 *
 * Only the prose is carried. The two tags the emitter writes, `@category` and
 * `@categoryDescription`, name the reference page a type is listed on and say
 * what that page is for, and stay out of the schema: this document groups by
 * channel, never by reference page. The emitter writes no `{@link}`, so a
 * `comment` that is not a plain string means its output has changed.
 */
function docOf(node) {
  const blocks = node.jsDoc ?? [];
  const parts = [];
  for (const block of blocks) {
    const comment = block.comment;
    if (comment === undefined) continue;
    if (typeof comment !== "string") {
      throw new Error(
        `asyncapi: TSDoc on ${node.name?.text ?? "<anonymous>"} is not plain text. ` +
          "The contract emitter has started writing tags or links; teach docOf about them.",
      );
    }
    parts.push(comment);
  }
  if (parts.length === 0) return undefined;
  // A hard-wrapped C# summary arrives wrapped at the same column it was
  // authored at. Left alone in markdown that is one paragraph, which is what it
  // was, so the wrapping is cosmetic and kept: rewrapping would churn the
  // emitted document on every re-indent of the C#.
  return parts.join("\n\n");
}

/** `deprecated: true` for a declaration tagged `@deprecated`, and nothing otherwise. */
function deprecationOf(node) {
  return ts.getJSDocDeprecatedTag(node) ? { deprecated: true } : {};
}

/** `Value<"m">` -> `m`, for the one generic whose argument is the unit token. */
function unitArgument(node, owner) {
  const args = node.typeArguments ?? [];
  if (args.length !== 1 || !ts.isLiteralTypeNode(args[0])) {
    throw new Error(
      `asyncapi: ${owner} is a quantity with no literal unit argument. ` +
        "Every Value/Vec3Of in the emitted contract carries one.",
    );
  }
  const literal = args[0].literal;
  if (!ts.isStringLiteral(literal)) {
    throw new Error(`asyncapi: ${owner}'s unit argument is not a string`);
  }
  return literal.text;
}

/**
 * A field's declared type, as the small closed model the schema builder walks.
 *
 * Every form is one the emitted contract actually contains. An unrecognised one
 * throws, naming the site, because the alternative is a schema that quietly
 * describes a field as less than it is.
 */
export function parseTypeNode(node, owner) {
  switch (node.kind) {
    case ts.SyntaxKind.StringKeyword:
      return { k: "prim", t: "string" };
    case ts.SyntaxKind.NumberKeyword:
      return { k: "prim", t: "number" };
    case ts.SyntaxKind.BooleanKeyword:
      return { k: "prim", t: "boolean" };
    case ts.SyntaxKind.AnyKeyword:
    case ts.SyntaxKind.UnknownKeyword:
      return { k: "opaque" };
    default:
      break;
  }

  if (ts.isArrayTypeNode(node)) {
    return { k: "array", of: parseTypeNode(node.elementType, owner) };
  }

  // `T | null`, which is how a nullable VALUE type is emitted: the wire keeps
  // the key and writes an explicit null, so the published type has to be able
  // to hold it (see `RtConfig.NullUnionApplies`). The null arm is dropped
  // rather than modelled, because this document already says the same thing
  // through the field's `optional` flag: `JsonSchema.decorate` turns an
  // optional into `type: [T, "null"]`. Modelling it here as well would emit
  // `["boolean","null","null"]`. Only that exact shape is accepted; any other
  // union falls through to the throw below.
  if (ts.isUnionTypeNode(node)) {
    const arms = node.types.filter(
      (arm) =>
        !(
          ts.isLiteralTypeNode(arm) &&
          arm.literal.kind === ts.SyntaxKind.NullKeyword
        ),
    );
    if (arms.length === 1 && arms.length < node.types.length) {
      return parseTypeNode(arms[0], owner);
    }
    // A field a requirement gates is its value OR the LockedValue naming what
    // is missing (`T | LockedValue`, or `T | null | LockedValue` when it is
    // also nullable). Each arm is a shape of its own, so the field is one of
    // them; the null arm is still the optional flag's to say.
    if (arms.length > 1) {
      return { k: "oneOf", of: arms.map((arm) => parseTypeNode(arm, owner)) };
    }
  }

  if (ts.isLiteralTypeNode(node) && ts.isStringLiteral(node.literal)) {
    return { k: "literal", v: node.literal.text };
  }

  if (ts.isTypeLiteralNode(node)) {
    const index = node.members.find(ts.isIndexSignatureDeclaration);
    if (index && node.members.length === 1) {
      return { k: "map", of: parseTypeNode(index.type, owner) };
    }
    throw new Error(
      `asyncapi: ${owner} is an inline object literal the model does not cover`,
    );
  }

  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    const name = node.typeName.text;
    if (name === "Value")
      return { k: "value", unit: unitArgument(node, owner) };
    if (name === "Vec3Of")
      return { k: "vec3", unit: unitArgument(node, owner) };
    return {
      k: "ref",
      name,
      args: (node.typeArguments ?? []).map((a) => parseTypeNode(a, owner)),
    };
  }

  throw new Error(
    `asyncapi: ${owner} has type form ${ts.SyntaxKind[node.kind]}, which the ` +
      "model does not cover. Add it to parseTypeNode rather than widening the schema.",
  );
}

/**
 * An enum member's integer value, which is the whole of what crosses the wire:
 * this codec serialises every enum as its ordinal, never as its name.
 *
 * A negative sentinel (`none = -1`) parses as a prefixed literal rather than a
 * numeric one, so both forms are read here and anything else throws. An implicit
 * value would be a silent renumbering hazard and the emitter has never written
 * one.
 */
function enumValue(member, owner, file) {
  const initialiser = member.initializer;
  const label = `${owner}.${member.name.getText(file)}`;
  if (initialiser && ts.isNumericLiteral(initialiser)) {
    return Number(initialiser.text);
  }
  if (
    initialiser &&
    ts.isPrefixUnaryExpression(initialiser) &&
    initialiser.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(initialiser.operand)
  ) {
    return -Number(initialiser.operand.text);
  }
  throw new Error(
    `asyncapi: ${label} has no explicit integer value. Enums cross this wire ` +
      "as their ordinal, so the value is the fact and cannot be implied.",
  );
}

function sourceOf(path) {
  return ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.ESNext,
    /* setParentNodes */ true,
  );
}

/**
 * Every interface and enum the generated contract declares.
 *
 * Interfaces keep their type parameters, because the four envelope types are
 * generic over their payload and the document binds those parameters per
 * channel.
 */
export function readContract(path) {
  const file = sourceOf(path);
  const interfaces = new Map();
  const enums = new Map();
  const methodLeaks = [];

  for (const statement of file.statements) {
    if (ts.isInterfaceDeclaration(statement)) {
      const name = statement.name.text;
      interfaces.set(name, {
        name,
        description: docOf(statement),
        ...deprecationOf(statement),
        typeParameters: (statement.typeParameters ?? []).map(
          (p) => p.name.text,
        ),
        extends: (statement.heritageClauses ?? []).flatMap((clause) =>
          clause.types.map((base) => {
            if (!ts.isIdentifier(base.expression)) {
              throw new Error(
                `asyncapi: ${name} extends an expression the model does not cover`,
              );
            }
            return base.expression.text;
          }),
        ),
        fields: statement.members
          .filter((member) => {
            // A method signature is not a wire field. Two of them reach the
            // emitted contract, from C# static factory helpers on a payload
            // type, and a schema that listed them would tell a reader the wire
            // carries a `Refused` property. Dropped here and COUNTED, because a
            // silent drop and a codegen leak look the same from the output.
            if (ts.isMethodSignature(member)) {
              methodLeaks.push(`${name}.${member.name.getText(file)}`);
              return false;
            }
            if (!ts.isPropertySignature(member) || !member.type) {
              throw new Error(
                `asyncapi: ${name} has a member the model does not cover`,
              );
            }
            return true;
          })
          .map((member) => {
            const field = member.name.getText(file);
            return {
              name: field,
              optional: member.questionToken !== undefined,
              description: docOf(member),
              ...deprecationOf(member),
              type: parseTypeNode(member.type, `${name}.${field}`),
            };
          }),
      });
      continue;
    }
    if (ts.isEnumDeclaration(statement)) {
      const name = statement.name.text;
      enums.set(name, {
        name,
        description: docOf(statement),
        ...deprecationOf(statement),
        members: statement.members.map((member) => ({
          name: member.name.getText(file),
          value: enumValue(member, name, file),
          description: docOf(member),
        })),
      });
    }
  }

  if (interfaces.size === 0) {
    throw new Error(`asyncapi: no interfaces parsed out of ${path}`);
  }
  const errorCodes = join(dirname(path), "error-codes.ts");
  if (existsSync(errorCodes)) {
    for (const [name, declaration] of readErrorCodes(errorCodes)) {
      enums.set(name, declaration);
    }
  }
  return { interfaces, enums, methodLeaks };
}

/**
 * The error-code vocabularies `error-codes.ts` declares, each as an enum whose
 * members are STRING ids, with the sentence an operator reads for each.
 *
 * The file is `export const X = { Member: "id", ... } as const` per holder plus
 * one table of every code; the table is where the sentence is, keyed by id.
 */
export function readErrorCodes(path) {
  const file = sourceOf(path);
  const sentences = new Map();
  const holders = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const name = declaration.name.getText(file);
      let initialiser = declaration.initializer;
      if (initialiser && ts.isAsExpression(initialiser)) {
        initialiser = initialiser.expression;
      }
      if (initialiser && ts.isArrayLiteralExpression(initialiser)) {
        for (const row of initialiser.elements) {
          const fields = objectFields(row, name, file);
          sentences.set(fields.id, fields.sentence);
        }
        continue;
      }
      if (!initialiser || !ts.isObjectLiteralExpression(initialiser)) {
        throw new Error(
          `asyncapi: ${name} in ${path} is neither a code holder nor the code table`,
        );
      }
      holders.push({ name, statement, initialiser });
    }
  }
  const enums = new Map();
  for (const { name, statement, initialiser } of holders) {
    enums.set(name, {
      name,
      description: docOf(statement),
      stringValued: true,
      members: initialiser.properties.map((property) => {
        if (
          !ts.isPropertyAssignment(property) ||
          !ts.isStringLiteral(property.initializer)
        ) {
          throw new Error(
            `asyncapi: ${name} has a member that is not a string id`,
          );
        }
        const value = property.initializer.text;
        return {
          name: property.name.getText(file),
          value,
          description: docOf(property),
          sentence: sentences.get(value),
        };
      }),
    });
  }
  return enums;
}

/** One row of the error-code table as plain strings, or null where the row says null. */
function objectFields(node, owner, file) {
  if (!ts.isObjectLiteralExpression(node)) {
    throw new Error(`asyncapi: ${owner} holds a row that is not an object`);
  }
  const fields = {};
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const init = property.initializer;
    fields[property.name.getText(file)] = ts.isStringLiteral(init)
      ? init.text
      : null;
  }
  return fields;
}

/**
 * The members of one generated map interface, e.g. `GeneratedTopicPayloadMap`.
 *
 * Returns `[key, parsedType]` pairs in declaration order, which is the emitter's
 * own sort and so is stable.
 */
export function readMapInterface(path, interfaceName) {
  const file = sourceOf(path);
  for (const statement of file.statements) {
    if (
      ts.isInterfaceDeclaration(statement) &&
      statement.name.text === interfaceName
    ) {
      return statement.members.map((member) => {
        if (!ts.isPropertySignature(member) || !member.type) {
          throw new Error(
            `asyncapi: ${interfaceName} has a member the model does not cover`,
          );
        }
        const key = ts.isStringLiteral(member.name)
          ? member.name.text
          : member.name.getText(file);
        return {
          key,
          type: parseTypeNode(member.type, `${interfaceName}["${key}"]`),
        };
      });
    }
  }
  throw new Error(`asyncapi: ${interfaceName} not found in ${path}`);
}
