const authService = require("../services/authService");
const {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  clearAuthCookies,
  setAuthCookies
} = require("../config/auth");

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function sendTokens(res, result) {
  setAuthCookies(res, result);
  return res.status(200).json({ success: true, user: result.user });
}

exports.registerCitizen = asyncRoute(async (req, res) => {
  const user = await authService.registerCitizen(req.body);
  return res.status(201).json({ success: true, user });
});

exports.loginUser = asyncRoute(async (req, res) => {
  const result = await authService.loginUser(req.body);
  return sendTokens(res, result);
});

exports.refreshAccessToken = asyncRoute(async (req, res) => {
  const token = req.cookies && req.cookies[REFRESH_COOKIE];
  const result = await authService.refreshAccessToken(token);
  return sendTokens(res, result);
});

exports.logoutUser = asyncRoute(async (req, res) => {
  await authService.logoutUser({
    refreshToken: req.cookies && req.cookies[REFRESH_COOKIE],
    accessToken: req.cookies && req.cookies[ACCESS_COOKIE]
  });
  clearAuthCookies(res);
  return res.status(204).end();
});

exports.getCurrentUser = asyncRoute(async (req, res) => {
  const user = await authService.getCurrentUser(req.user._id);
  return res.status(200).json({ success: true, user });
});