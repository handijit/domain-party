import { library } from "@handijitcom/config/dependency-cruiser";

// The same layers as eslint.config.mjs, checked on the resolved paths: an entry reaches another
// only by its published name (which tsconfig paths point back at the barrel), the pure entry
// stays off Node, React and the DOM, the sqlite entry off React, and nothing reaches a dev-only
// dependency or the tests.
export default library({
  layers: {
    index: { path: "^lib/(index\\.ts$|shared/|types/)", environment: "shared" },
    sqlite: { environment: "main" },
    react: { environment: "renderer" },
    testing: { environment: "main" },
  },
  // The entry barrels are what consumers import; nothing in lib/ imports them by path.
  entries: ["^lib/(index|sqlite|react|testing)\\.ts$"],
});
