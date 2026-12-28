import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest(({ inject }) => ({
            wrangler: { configPath: "./wrangler.toml" },
            miniflare: {
              bindings: {
                HOSTS: "relay.test",
                LOG_LEVEL: "error",
                TOKEN_SECRET: "only-for-tests-only-for-tests-only-for-tests",
                TURN_KEY_ID: "",
                TURN_KEY_API_TOKEN: "",
                TURN_ANALYTICS_TOKEN: "",
                TURN_API: inject("standIn"),
                TURN_ANALYTICS_API: `${inject("standIn")}/graphql`,
                TURN_CREDENTIALS_PER_DEVICE_AND_DAY: 3,
                TURN_CREDENTIALS_PER_ADDRESS_AND_DAY: 4,
                TURN_CREDENTIALS_PER_DAY: 5,
                TURN_CREDENTIALS_PER_MONTH: 7,
                TURN_GIGABYTES_PER_MONTH: 1,
              },
            },
          })),
        ],
        test: { name: "worker", include: ["test/worker/*.test.ts"], globalSetup: ["test/stand-in.ts"], fileParallelism: false },
      },
      // The Worker's own runtime does not serve files, so these run "wrangler dev" around it.
      { test: { name: "files", include: ["test/files/*.test.ts"], testTimeout: 30_000, hookTimeout: 60_000 } },
    ],
  },
});
