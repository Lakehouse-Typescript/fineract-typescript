export class FineractError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly parameter?: string,
  ) {
    super(message);
    this.name = "FineractError";
  }

  toJSON() {
    return {
      developerMessage: this.message,
      httpStatusCode: String(this.status),
      defaultUserMessage: this.message,
      userMessageGlobalisationCode: this.code,
      errors: [
        {
          defaultUserMessage: this.message,
          developerMessage: this.message,
          userMessageGlobalisationCode: this.code,
          parameterName: this.parameter,
          args: [],
        },
      ],
    };
  }
}
export function requireThat(
  value: unknown,
  message: string,
  parameter?: string,
  code = "error.msg.validation",
  status = 400,
): asserts value {
  if (!value) throw new FineractError(status, code, message, parameter);
}
export function missing(kind: string, id: string | number): never {
  throw new FineractError(404, "error.msg." + kind + ".not.found", kind + " " + id + " was not found.");
}
export function int(value: unknown, field: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  requireThat(
    typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max,
    field + " must be an integer in range.",
    field,
  );
  return value;
}
export function text(value: unknown, field: string, max = 255): string {
  requireThat(
    typeof value === "string" && value.trim().length > 0 && value.trim().length <= max,
    field + " must be a nonempty string up to " + max + " characters.",
    field,
  );
  return value.trim();
}
export function optional(value: unknown, field: string): string | undefined {
  if (value == null || value === "") return undefined;
  return text(value, field);
}
export function flag(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new FineractError(400, "error.msg.invalid.boolean", "Expected a boolean value.");
}
export function office(value: unknown): 1 {
  requireThat(value === undefined || int(value, "officeId") === 1, "The local office has ID 1.", "officeId");
  return 1;
}
export function supported(value: unknown, feature: string): void {
  requireThat(
    !value,
    feature + " is outside this release's supported terms.",
    feature,
    "error.msg.unsupported",
  );
}
export function state(value: unknown, message: string): asserts value {
  requireThat(value, message, undefined, "error.msg.invalid.state", 403);
}
