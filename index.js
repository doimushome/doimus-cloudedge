const CloudEdgeClient = require("./CloudEdgeClient");

let client = null;
let devices = new Map();
let pollTimer = null;
let savedApi = null;
let log = null;
let syncing = false;
let restartTimer = null;
let currentCfg = null;

function scheduleRestart() {
  if (!currentCfg || !savedApi) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = null;
    module.exports.stop();
    module.exports.start(currentCfg, savedApi);
  }, 500);
  restartTimer.unref();
}

module.exports = {
  start(cfg, api) {
    savedApi = api;
    currentCfg = cfg;
    log = (level, msg) => api.log(level, `[CloudEdge] ${msg}`);
    client = new CloudEdgeClient({
      email: cfg.email,
      password: cfg.password,
      region: cfg.region || "eu",
    });

    // Setup-time connection test: signs in with the config the plugin holds and
    // counts the account's cameras. A wrong password is reported here with the
    // vendor's own words instead of surfacing later as "no devices".
    api.onAction(async (action, params = {}) => {
      if (action === "cloudedge.status") {
        if (devices.size > 0) return { state: "linked", deviceCount: devices.size };
        return { state: "waiting" };
      }
      if (action === "cloudedge.login") {
        const email = String(params.email || "").trim();
        const password = String(params.password || "");
        if (!email || !password) {
          return { ok: false, message: "Enter your CloudEdge/Meari email and password, then tap Sign in." };
        }
        try {
          const count = await probeDevices(email, password, cfg.region || "eu");
          scheduleRestart();
          return { ok: true, message: `Signed in — ${count} device${count === 1 ? "" : "s"} found.` };
        } catch (err) {
          return { ok: false, message: `CloudEdge sign-in failed: ${err.message || err}` };
        }
      }
      if (action !== "testConfig") return undefined;
      const testCfg = api.getConfig();
      if (!testCfg.email || !testCfg.password) {
        return { ok: false, message: "Enter your CloudEdge/Meari email and password first." };
      }
      try {
        const count = await probeDevices(testCfg.email, testCfg.password, testCfg.region || "eu");
        return {
          ok: true,
          message: `Signed in — ${count} device${count === 1 ? "" : "s"}`,
        };
      } catch (err) {
        return { ok: false, message: err.message || String(err) };
      }
    });

    if (!client.accessToken && (!cfg.email || !cfg.password)) {
      log(
        "error",
        "Not signed in — use Sign in with CloudEdge above.",
      );
      return;
    }

    api.onCommand(async (deviceId, key, value) => {
      const info = devices.get(deviceId);
      if (!info) return;

      try {
        if (key === "on") {
          await client._request("POST", "/openapi/device/push/set", {
            device_id: info.device_id,
            status: value ? 1 : 0,
          });
          api.updateDeviceState(deviceId, { on: value });
        }
      } catch (e) {
        log("error", `Command failed for ${deviceId}: ${e.message}`);
      }
    });

    syncDevices(cfg, api).catch((e) =>
      log("error", `Initial sync error: ${e.message}`),
    );

    const intervalMs = Math.max(5, cfg.pollInterval || 30) * 1000;
    pollTimer = setInterval(async () => {
      if (syncing) return;
      syncing = true;
      try {
        try {
          await syncDevices(cfg, api);
        } catch (e) {
          log("error", `Poll failed: ${e.message}`);
        }
        for (const [did, info] of devices) {
          if (!info) continue;
          try {
            const snapshot = await client._request(
              "GET",
              "/openapi/device/snapshot",
              { device_id: info.device_id },
            );
            const frame = snapshot.data?.snapshot
              ? Buffer.from(snapshot.data.snapshot, "base64")
              : null;
            if (frame) {
              api.sendMjpegFrame(did, "main", frame);
              api.updateDeviceImage(
                did,
                "snapshot_latest",
                frame,
                "image/jpeg",
              );
            }
          } catch (_) {
            /* snapshot best-effort */
          }
        }
      } finally {
        syncing = false;
      }
    }, intervalMs);
    pollTimer.unref();
  },

  setConfig(cfg) {
    this.stop();
    this.start(cfg, savedApi);
  },

  stop() {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    if (client) {
      client.logout().catch(() => {});
      client = null;
    }
    devices.clear();
  },
};

async function probeDevices(email, password, region) {
  const probe = new CloudEdgeClient({ email, password, region });
  await probe.login();
  const list = await probe.listDevices();
  return Array.isArray(list) ? list.length : 0;
}

async function syncDevices(cfg, api) {
  const rawDevices = (await client.listDevices()) || [];
  const seen = new Set();

  for (const device of rawDevices) {
    const did = `cloudedge-${device.device_id}`;
    seen.add(did);

    const caps = ["online"];
    const state = {
      online: device.online_status === 1 || device.is_online === true,
    };

    if (device.battery_percentage !== undefined) {
      caps.push("battery", "battery_low");
      state.battery = device.battery_percentage;
      state.battery_low = device.battery_percentage < 20;
    }

    if (cfg.pushSwitches?.some((ps) => ps.deviceId === device.device_id)) {
      caps.push("on");
      state.on = false;
    }

    if (!devices.has(did)) {
      api.registerDevice({
        id: did,
        name: device.device_name || device.device_id,
        type: "camera",
        capabilities: caps,
        state,
      });
      log(
        "info",
        `Registered camera: ${device.device_name || device.device_id}`,
      );
    }

    devices.set(did, device);
    api.updateDeviceState(did, state);
  }

  const staleIds = [...devices.keys()].filter((did) => !seen.has(did));
  for (const did of staleIds) {
    devices.delete(did);
    log("info", `Removed stale device: ${did}`);
  }
}
