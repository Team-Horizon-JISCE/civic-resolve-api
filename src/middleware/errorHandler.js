module.exports = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  let statusCode = err.statusCode || err.status || 500;
  let message = statusCode < 500 ? err.message : "Internal server error";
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

  if (statusCode >= 500) console.error("Request failed:", err.name || "Error");

  return res.status(statusCode).json({
    success: false,
    message,
    ...(details ? { details } : {})
  });
};