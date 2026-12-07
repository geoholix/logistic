// Authentication in the browser
//  - tiger (ArcGIS Online): OAuth user sign-in (client ID only) — AI assistant + geocoding
//  - APCOP / gis.esriindonesia (ArcGIS Enterprise): app tokens fetched from server.mjs (secrets stay on the server)
const [IdentityManager, OAuthInfo] = await $arcgis.import([
  "@arcgis/core/identity/IdentityManager.js",
  "@arcgis/core/identity/OAuthInfo.js",
]);

/**
 * @param {{ services: {key: string, url: string}[] }} opts  services needing an app token
 * @returns {{ tigerSignedIn: boolean, tokens: Record<string, boolean> }}
 */
export async function initAuth({ services = [] } = {}) {
  let cfg;
  try {
    cfg = await fetch("./api/auth-config").then((r) => r.json());
  } catch {
    console.warn("[auth] /api/auth-config unavailable — start the app with `npm start`.");
    return { tigerSignedIn: false, tokens: {} };
  }

  // tiger: register OAuth so the assistant's "Sign in" uses it; don't force sign-in on load
  let tigerSignedIn = false;
  if (cfg.tiger.clientId) {
    IdentityManager.registerOAuthInfos([
      new OAuthInfo({ appId: cfg.tiger.clientId, portalUrl: cfg.tiger.portalUrl, popup: false, flowType: "authorization-code" }),
    ]);
    try {
      await IdentityManager.checkSignInStatus(`${cfg.tiger.portalUrl}/sharing`);
      tigerSignedIn = true;
    } catch {
      /* not signed in yet */
    }
  }

  // Enterprise services
  //  - auth "oauth": OAuth 2.0 user sign-in to that portal (redirect to its login page, back to this app);
  //    the redirect URL (e.g. http://localhost:8082) must be registered on the portal's OAuth app.
  //  - auth "proxy": requests go through server.mjs /proxy, which adds the portal's app token server-side.
  const [esriConfig] = await $arcgis.import(["@arcgis/core/config.js"]);
  const tokens = {};
  const proxyOrigins = new Set();
  const oauthDone = new Set();
  for (const s of services) {
    const portal = cfg.portals?.[s.key];
    if (!portal?.portalUrl) {
      tokens[s.key] = false;
      continue;
    }
    if (s.auth === "oauth" && portal.clientId) {
      if (oauthDone.has(s.key)) continue;
      oauthDone.add(s.key);
      IdentityManager.registerOAuthInfos([
        new OAuthInfo({ appId: portal.clientId, portalUrl: portal.portalUrl, popup: false, flowType: "authorization-code" }),
      ]);
      const sharing = `${portal.portalUrl}/sharing`;
      try {
        await IdentityManager.checkSignInStatus(sharing);
      } catch {
        await IdentityManager.getCredential(sharing); // redirects to the portal login, returns here
      }
      tokens[s.key] = true;
    } else if (portal.available) {
      proxyOrigins.add(new URL(s.url).origin);
      proxyOrigins.add(new URL(portal.portalUrl).origin);
      tokens[s.key] = true;
    } else {
      tokens[s.key] = false;
    }
  }
  for (const origin of proxyOrigins) esriConfig.request.proxyRules.push({ urlPrefix: origin, proxyUrl: new URL("./proxy", location.href).href });
  return { tigerSignedIn, tokens, tigerPortalUrl: cfg.tiger.portalUrl };
}
