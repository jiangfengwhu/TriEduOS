import type {
  JsonSchema,
  SchemaValidationIssue,
  SchemaValidationResult,
} from "./types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateNode(
  schema: JsonSchema,
  value: unknown,
  path: string,
  issues: SchemaValidationIssue[],
): void {
  if (schema.type) {
    switch (schema.type) {
      case "object":
        if (!isPlainObject(value)) {
          issues.push({
            path,
            keyword: "type",
            message: `${path} must be an object`,
          });
          return;
        }
        break;
      case "string":
        if (typeof value !== "string") {
          issues.push({
            path,
            keyword: "type",
            message: `${path} must be a string`,
          });
          return;
        }
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) {
          issues.push({
            path,
            keyword: "type",
            message: `${path} must be a finite number`,
          });
          return;
        }
        break;
      case "integer":
        if (typeof value !== "number" || !Number.isInteger(value)) {
          issues.push({
            path,
            keyword: "type",
            message: `${path} must be an integer`,
          });
          return;
        }
        break;
      case "boolean":
        if (typeof value !== "boolean") {
          issues.push({
            path,
            keyword: "type",
            message: `${path} must be a boolean`,
          });
          return;
        }
        break;
      case "array":
        if (!Array.isArray(value)) {
          issues.push({
            path,
            keyword: "type",
            message: `${path} must be an array`,
          });
          return;
        }
        break;
    }
  }

  if (schema.enum && schema.enum.length > 0) {
    if (!schema.enum.includes(value as string | number | boolean)) {
      issues.push({
        path,
        keyword: "enum",
        message: `${path} must be one of: ${schema.enum.join(", ")}`,
      });
    }
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push({
        path,
        keyword: "minLength",
        message: `${path} must be at least ${schema.minLength} characters long`,
      });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push({
        path,
        keyword: "maxLength",
        message: `${path} must be at most ${schema.maxLength} characters long`,
      });
    }
    if (schema.pattern !== undefined) {
      try {
        const regex = new RegExp(schema.pattern);
        if (!regex.test(value)) {
          issues.push({
            path,
            keyword: "pattern",
            message: `${path} does not match required pattern ${schema.pattern}`,
          });
        }
      } catch {
        issues.push({
          path,
          keyword: "pattern",
          message: `Invalid schema regex pattern on ${path}`,
        });
      }
    }
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push({
        path,
        keyword: "minimum",
        message: `${path} must be >= ${schema.minimum}`,
      });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push({
        path,
        keyword: "maximum",
        message: `${path} must be <= ${schema.maximum}`,
      });
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push({
        path,
        keyword: "minItems",
        message: `${path} must contain at least ${schema.minItems} item(s)`,
      });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push({
        path,
        keyword: "maxItems",
        message: `${path} must contain at most ${schema.maxItems} item(s)`,
      });
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        validateNode(schema.items, value[i], `${path}[${i}]`, issues);
      }
    }
  }

  if (isPlainObject(value)) {
    const props = schema.properties ?? {};
    if (schema.required) {
      for (const key of schema.required) {
        if (value[key] === undefined || value[key] === null) {
          issues.push({
            path: path === "$" ? key : `${path}.${key}`,
            keyword: "required",
            message: `Missing required field "${key}"`,
          });
        }
      }
    }

    for (const [key, propValue] of Object.entries(value)) {
      if (propValue === undefined) continue;
      const fieldPath = path === "$" ? key : `${path}.${key}`;
      const propSchema = props[key];
      if (propSchema) {
        validateNode(propSchema, propValue, fieldPath, issues);
      } else if (schema.additionalProperties === false) {
        issues.push({
          path: fieldPath,
          keyword: "additionalProperties",
          message: `Unknown field "${key}" is not allowed`,
        });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateNode(schema.additionalProperties, propValue, fieldPath, issues);
      }
    }
  }
}

export function validateJsonSchema<T = Record<string, unknown>>(
  schema: JsonSchema,
  rawArgs: unknown,
): SchemaValidationResult<T> {
  const normalized =
    rawArgs === undefined || rawArgs === null
      ? schema.type === "object"
        ? {}
        : rawArgs
      : rawArgs;

  const issues: SchemaValidationIssue[] = [];
  validateNode(schema, normalized, "$", issues);

  if (issues.length > 0) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "),
      errors: issues,
    };
  }

  return {
    ok: true,
    value: normalized as T,
  };
}
