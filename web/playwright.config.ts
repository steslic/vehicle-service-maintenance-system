import {readFileSync} from "node:fs";
import {defineConfig} from "@playwright/test";

const emptyServerEnvironment=Object.fromEntries([...readFileSync(".env.example","utf8").matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map(match=>[match[1],""]));
export default defineConfig({
  testDir:"./e2e", fullyParallel:false, workers:1, timeout:30000,
  use:{channel:process.env.VSM_BROWSER_CHANNEL,baseURL:"http://127.0.0.1:3107",viewport:{width:1280,height:900},trace:"retain-on-failure"},
  webServer:{command:"npm run start -- --hostname 127.0.0.1 --port 3107",url:"http://127.0.0.1:3107/parts",reuseExistingServer:false,timeout:60000,env:{...emptyServerEnvironment,NEXT_TELEMETRY_DISABLED:"1"}},
});
