require("dotenv").config();

const mongoose = require("mongoose");
const app = require("./src/app");
const connectDB = require("./src/config/db");
const { getAuthConfig } = require("./src/config/auth");
const cloudinary = require("./src/config/cloudinary");
const { startEscalationJob } = require("./src/jobs/escalationJob");
const { stopAll } = require("./src/config/cron");

let server;
let shutdownPromise;

async function startServer() {
  const port = Number(process.env.PORT || 5000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }

  getAuthConfig();
  const cloudinaryStatus = await cloudinary.verifyConfiguration();
  if (!cloudinaryStatus.configured) {
    console.warn("Cloudinary is not configured; complaint image uploads are disabled");
  } else if (cloudinaryStatus.verified) {
    console.log("Cloudinary image upload configuration verified");
  } else {
    const status = cloudinaryStatus.statusCode
      ? ` (HTTP ${cloudinaryStatus.statusCode})`
      : "";
    console.warn(`Cloudinary startup verification failed${status}; image uploads may fail`);
  }
  await connectDB();
  startEscalationJob();
  server = app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
  });
  return server;
}

function shutdown(signal) {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    console.log(`Shutting down after ${signal}`);
    await stopAll();
    if (server) {
      const closeServer = new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
      if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
      await closeServer;
    }
    await mongoose.disconnect();
  })();
  return shutdownPromise;
}

process.once("SIGINT", () => {
  shutdown("SIGINT").catch(error => {
    console.error("Graceful shutdown failed:", error.name || "Error");
    process.exitCode = 1;
  });
});
process.once("SIGTERM", () => {
  shutdown("SIGTERM").catch(error => {
    console.error("Graceful shutdown failed:", error.name || "Error");
    process.exitCode = 1;
  });
});

startServer().catch(error => {
  console.error("Server startup failed:", error.message);
  process.exitCode = 1;
});

module.exports = { shutdown, startServer };
