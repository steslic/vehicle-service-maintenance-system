// Private HTTPS entry point around Next's production request handlers.
import {readFileSync} from "node:fs";
import {createServer} from "node:https";
import {createRequire} from "node:module";
if(process.env.VSM_WEB_PRIVATE_FIXTURE!=="1" || !/^vsm_dev_web_[a-f0-9]{12}$/.test(process.env.MYSQL_DATABASE??""))throw new Error("Private fixture required");
process.env.__NEXT_PRIVATE_ORIGIN=process.env.OIDC_APP_URL;
const require=createRequire(import.meta.url);
const {getRequestHandlers}=require("next/dist/server/lib/start-server");
let handler;
const server=createServer({key:readFileSync(process.env.VSM_FIXTURE_TLS_KEY),cert:readFileSync(process.env.VSM_FIXTURE_TLS_CERT)},(request,response)=>handler(request,response));
const handlers=await getRequestHandlers({dir:process.cwd(),isDev:false,hostname:"127.0.0.1",port:Number(process.env.VSM_AUDIT_PORT),server,experimentalHttpsServer:true});
handler=handlers.requestHandler;
server.listen(Number(process.env.VSM_AUDIT_PORT),"127.0.0.1",()=>process.send?.({ready:true}));
process.on("SIGTERM",()=>{server.close();process.exit(0);});
process.on("disconnect",()=>{server.close();process.exit(0);});
