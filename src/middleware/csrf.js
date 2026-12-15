const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const AUTH_COOKIES = ["accessToken", "refreshToken"];

function isAllowedOrigin(origin, req) {
  const configuredOrigins = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);

  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.origin !== origin) return false;
    if (configuredOrigins.includes(origin)) return true;

    const requestOrigin = new URL(`${req.protocol}://${req.get("host")}`).origin;
    return requestOrigin === origin;
  } catch {
    return false;
  }
}

module.exports = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();

  const fetchSite = req.get("sec-fetch-site");
  if (fetchSite === "cross-site") {
    const error = new Error("Cross-site request rejected");
    error.statusCode = 403;
    return next(error);
  }

  const origin = req.get("origin");
  if (origin && !isAllowedOrigin(origin, req)) {
    const error = new Error("Request origin is not allowed");
    error.statusCode = 403;
    return next(error);
  }

  const hasAuthCookie = AUTH_COOKIES.some(name => req.cookies && req.cookies[name]);
  if (hasAuthCookie && !origin) {
    const error = new Error("Origin header is required for cookie-authenticated requests");
    error.statusCode = 403;
    return next(error);
  }

  return next();
};
