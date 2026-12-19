const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

function sessionFile() {
  const dir = process.env.DOIMUS_DATA || path.join(os.homedir(), ".doimus");
  return path.join(dir, "doimus-cloudedge-session.json");
}

function truncate(value, n) {
  const s =
    value == null ? "null" : typeof value === "string" ? value : JSON.stringify(value);
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

const APP = "cloudedge";

const REGIONS = {
  eu: {
    api: "https://openapi-euce.mearicloud.com",
    app: APP,
    countryCode: "+41",
    timezone: "Europe/Zurich",
  },
  us: {
    api: "https://openapi-usce.mearicloud.com",
    app: APP,
    countryCode: "+1",
    timezone: "America/New_York",
  },
  cn: {
    api: "https://openapi.mearicloud.com",
    app: APP,
    countryCode: "+86",
    timezone: "Asia/Shanghai",
  },
  ot: {
    api: "https://openapi-asce.mearicloud.com",
    app: APP,
    countryCode: "+65",
    timezone: "Asia/Singapore",
  },
};

class CloudEdgeClient {
  constructor({ email, password, region = "eu" }) {
    this.email = email;
    this.password = password;
    this.region = REGIONS[region] || REGIONS.eu;
    this.baseUrl = this.region.api;
    this.accessToken = null;
    this.userId = null;
    this.clientId = this._generateClientId();
    this.regionKey = region;
    // Restore a cached session so restarts do not need the password. The
    // client id travels with it: the token was issued to that identity.
    try {
      const raw = JSON.parse(fs.readFileSync(sessionFile(), "utf8"));
      if (raw && raw.accessToken && raw.region === this.regionKey) {
        this.accessToken = raw.accessToken;
        this.userId = raw.userId || null;
        if (raw.clientId) this.clientId = raw.clientId;
      }
    } catch (_) {
      /* no cached session */
    }
  }

  _saveSession() {
    if (!this.accessToken) return;
    try {
      const file = sessionFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ accessToken: this.accessToken, userId: this.userId, clientId: this.clientId, region: this.regionKey }),
        { mode: 0o600 },
      );
      fs.renameSync(tmp, file);
    } catch (_) {
      /* caching is best-effort */
    }
  }

  _generateClientId() {
    const hex = crypto.randomBytes(6).toString("hex").toUpperCase();
    return "CET_" + hex.match(/../g).join(":");
  }

  async _request(method, path, data = {}, useAuth = true) {
    const attempt = async () => {
      const headers = {};
      if (useAuth && this.accessToken) {
        headers["access_token"] = this.accessToken;
        headers["userid"] = this.userId;
        headers["client_id"] = this.clientId;
      }
      headers["timestamp"] = Math.floor(Date.now() / 1000);
      headers["Content-Type"] = "application/json";

      const isGet = method === "GET";
      const fullPath =
        isGet && data && Object.keys(data).length > 0
          ? `${path}?${new URLSearchParams(data).toString()}`
          : path;

      let res;
      try {
        res = await fetch(`${this.baseUrl}${fullPath}`, {
          method,
          headers,
          body: isGet ? undefined : JSON.stringify(data),
          signal: AbortSignal.timeout(15000),
        });
      } catch (err) {
        if (err.name === "TimeoutError") throw new Error("Request timeout");
        throw new Error(err.cause?.message || err.message);
      }

      const raw = await res.text();
      let responseData = null;
      if (raw) {
        try {
          responseData = JSON.parse(raw);
        } catch (e) {
          throw new Error(`Invalid JSON response for ${method} ${path}`);
        }
      }
      const status = res.status;
      if (
        responseData == null ||
        typeof responseData !== "object" ||
        Array.isArray(responseData)
      ) {
        throw {
          response: {
            status,
            data: responseData,
          },
           message: `Unexpected API response for ${method} ${path}: status=${status} body=${truncate(responseData, 300)}`,
        };
      }
      if (responseData?.code !== 0) {
        const err = new Error(
          `API Error ${responseData?.code}: ${responseData?.msg || responseData?.message || "Unknown error"}`,
        );
        err.response = { status, data: responseData };
        throw err;
      }
      return responseData;
    };

    try {
      return await attempt();
    } catch (error) {
      if (
        error.response?.data?.code === 10002 ||
        error.response?.data?.code === 10001
      ) {
        await this.login();
        return await attempt();
      }
      if (error.response && error.response.status) {
        throw new Error(
          `Request failed (${error.response.status}) for ${method} ${path}: ${truncate(error.response.data, 300)}`,
        );
      }
      throw error;
    }
  }

  async login() {
    const loginData = {
      email: this.email,
      password: this.password,
      client_id: this.clientId,
      app: this.region.app,
      country_code: this.region.countryCode,
      timezone: this.region.timezone,
    };

    const response = await this._request("POST", "/openapi/user/login", loginData, false);

    this.accessToken = response.data.access_token;
    this.userId = response.data.user_id;
    this._saveSession();

    return response.data;
  }

  async listDevices() {
    const response = await this._request("GET", "/openapi/device/list");
    return response.data;
  }

  async logout() {
    await this._request("POST", "/openapi/user/logout", {
      client_id: this.clientId,
    }).catch(() => {});
    this.accessToken = null;
    this.userId = null;
  }
}

module.exports = CloudEdgeClient;
