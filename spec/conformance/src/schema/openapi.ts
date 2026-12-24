import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { parse } from "yaml";

type Json = Record<string, any>;

const DIR = join(import.meta.dir, "../../../openapi");

export const loadSpec = async (name: "relay" | "receiver"): Promise<Json> =>
  parse(await Bun.file(join(DIR, `${name}.yaml`)).text()) as Json;

const pointer = (...parts: string[]): string =>
  `#/${parts.map((p) => encodeURIComponent(p.replaceAll("~", "~0").replaceAll("/", "~1"))).join("/")}`;

/** Checks HTTP answers against an OpenAPI file. */
export class ApiChecker {
  private readonly ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  private readonly compiled = new Map<string, ValidateFunction>();

  constructor(private readonly spec: Json) {
    this.ajv.addSchema(spec, "spec");
  }

  static load = async (name: "relay" | "receiver"): Promise<ApiChecker> => new ApiChecker(await loadSpec(name));

  /** The path template that a real path belongs to. */
  route(path: string): string | undefined {
    const parts = path.split("/");
    const fits = (template: string): boolean => {
      const t = template.split("/");
      return t.length === parts.length && t.every((piece, i) => (piece.startsWith("{") ? parts[i] !== "" : piece === parts[i]));
    };
    return Object.keys(this.spec["paths"])
      .sort((a, b) => Number(a.includes("{")) - Number(b.includes("{")))
      .find(fits);
  }

  /** What is wrong with an answer, or null. */
  problem(method: string, path: string, status: number, type: string | null, body: unknown, headers: Headers): string | null {
    const route = this.route(path);
    const operation = route === undefined ? undefined : this.spec["paths"][route][method.toLowerCase()];
    const isError = status >= 400;
    let at: string | undefined;
    let response: Json | undefined;
    if (operation !== undefined) {
      const listed = operation.responses[String(status)] as Json | undefined;
      if (listed?.["$ref"]) {
        at = listed["$ref"];
        response = this.at(listed["$ref"]);
      } else if (listed) {
        at = pointer("paths", route!, method.toLowerCase(), "responses", String(status));
        response = listed;
      }
    }
    if (!response) {
      if (!isError) return `${method} ${route ?? path} has no ${status} in the OpenAPI file`;
      at = "#/components/responses/Error";
      response = this.at(at);
    }
    for (const [name, header] of Object.entries((response["headers"] ?? {}) as Json)) {
      const value = headers.get(name);
      if (value === null) return `the ${name} header is missing on ${status}`;
      if (header.schema?.type === "integer" && !(/^\d+$/.test(value) && Number(value) >= (header.schema.minimum ?? 0)))
        return `${name} is "${value}", not a number of seconds`;
    }
    const content = Object.entries((response["content"] ?? {}) as Json)[0];
    if (!content) return null;
    const [media, { schema }] = content;
    if (!type?.toLowerCase().startsWith(media)) return `the content type is ${type}, not ${media}`;
    if (media !== "application/json") return null;
    const ref = schema.$ref ?? `${at}/content/${encodeURIComponent(media.replace("/", "~1"))}/schema`;
    const validate = this.compile(ref);
    return validate(body) ? null : this.ajv.errorsText(validate.errors, { dataVar: "body" });
  }

  schema(name: string): (value: unknown) => string | null {
    const validate = this.compile(`#/components/schemas/${name}`);
    return (value) => (validate(value) ? null : this.ajv.errorsText(validate.errors, { dataVar: name }));
  }

  private compile(ref: string): ValidateFunction {
    let v = this.compiled.get(ref);
    if (!v) {
      v = this.ajv.compile({ $ref: `spec${ref}` });
      this.compiled.set(ref, v);
    }
    return v;
  }

  private at(ref: string): Json {
    return ref
      .slice(2)
      .split("/")
      .reduce((node: Json, key) => node[decodeURIComponent(key).replaceAll("~1", "/").replaceAll("~0", "~")], this.spec);
  }
}
