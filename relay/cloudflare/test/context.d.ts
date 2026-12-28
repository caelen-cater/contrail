import "vitest";

declare module "vitest" {
  interface ProvidedContext {
    /** The address of the server in stand-in.ts. */
    standIn: string;
  }
}
