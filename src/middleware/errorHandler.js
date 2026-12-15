function isDevelopment() {
  return process.env.NODE_ENV === "development" || !process.env.NODE_ENV;
}

function redactSensitive(value) {
  return String(value || "")
    .replace(/(mongodb(?:\+srv)?:\/\/)[^/\s@]+@/gi, "$1[REDACTED]@")
    .replace(/\b(password|passphrase|secret|token|api[_-]?key|authorization|cookie)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1$2[REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED JWT]");
}

function errorSummary(error, depth = 0) {
  const summary = {
    name: error.name || "Error",
    message: redactSensitive(error.message || "Unknown error"),
    stack: error.stack ? redactSensitive(error.stack) : undefined
  };

  if (error.code !== undefined) summary.code = error.code;
  if (error.keyPattern) summary.mongoKeyPattern = Object.keys(error.keyPattern);
  if (error.errors && typeof error.errors === "object") {
    summary.mongoValidationErrors = Object.values(error.errors).map(validationError => ({
      field: validationError.path,
      kind: validationError.kind,
      message: redactSensitive(validationError.message)
    }));
  }
  if (error.cause && depth < 2) {
    summary.cause = errorSummary(error.cause, depth + 1);
  }
  return summary;
}

function developmentMessage(error) {
  const messages = [];
  let current = error;
  let depth = 0;
  while (current && depth < 3) {
    if (current.message) messages.push(current.message);
    current = current.cause;
    depth += 1;
  }
  return redactSensitive(messages.join(": ") || "Request failed");
}

module.exports = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  let statusCode = err.statusCode || err.status || 500;
  let message = statusCode < 500 || err.expose ? err.message : "Internal server error";
  let details;

  if (err.name === "ValidationError") {
    statusCode = 400;
    message = "Validation failed";
    details = Object.values(err.errors).map(error => ({
      field: error.path,
      message: error.message
    }));
  } else if (err.code === 11000) {
    statusCode = 409;
    message = "A record with this value already exists";
  } else if (err.type === "entity.parse.failed") {
    statusCode = 400;
    message = "Invalid JSON request body";
  }

  if (isDevelopment() && (
    statusCode >= 500 ||
    err.name === "ValidationError" ||
    err.code === 11000
  )) {
    console.error("Request error:", JSON.stringify({
      statusCode,
      ...errorSummary(err)
    }, null, 2));
  }

  if (isDevelopment() && statusCode >= 500) {
    message = developmentMessage(err);
  }

  return res.status(statusCode).json({
    success: false,
    message,
    ...(details ? { details } : {})
  });
};