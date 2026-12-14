// Wires the modules together. Importing config first keeps the PUBLIC_URL/OP_KEY guard ahead of everything else.
import type { AddressInfo } from "node:net";
import { ARCHIL_OFF, PORT } from "./config.ts";
import { engineMode } from "./load.ts";
import { startTickLoop } from "./tick.ts";
import { startHeartbeat, attachWs } from "./ws.ts";
import { server } from "./http.ts";
import { seatAgents, setDoorUrl } from "./door.ts";
import "./agents.ts";
import "./derive.ts";
import "./autoplay.ts";
import "./webcheck-hook.ts";

startTickLoop();
startHeartbeat();

process.on("uncaughtException", (e) => console.error("[server] uncaughtException", e));
process.on("unhandledRejection", (e) => console.error("[server] unhandledRejection", e));

attachWs(server);
server.listen(PORT, "0.0.0.0", () => {
  const { port } = server.address() as AddressInfo; // the real port, which differs from PORT when PORT=0
  setDoorUrl(`http://127.0.0.1:${port}`);
  seatAgents();
  console.log(`[server] http://0.0.0.0:${port}  /join  /op  /screen  /qr.svg  ws:/ws  (archil: ${engineMode}${ARCHIL_OFF ? ", forced off" : ""})`);
});
