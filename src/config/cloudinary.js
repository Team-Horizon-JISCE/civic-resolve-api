const cloudinary = require("cloudinary").v2;

function isConfigured() {
  return [
    process.env.CLOUDINARY_CLOUD_NAME,
    process.env.CLOUDINARY_API_KEY,
    process.env.CLOUDINARY_API_SECRET
  ].every(value => typeof value === "string" && value.trim().length > 0);
}

function configure() {
  if (!isConfigured()) return false;
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME.trim(),
    api_key: process.env.CLOUDINARY_API_KEY.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET.trim(),
    secure: true
  });

  const configured = cloudinary.config();
  return Boolean(configured.cloud_name && configured.api_key && configured.api_secret);
}

async function verifyConfiguration() {
  if (!configure()) return { configured: false, verified: false };
  try {
    await cloudinary.api.ping({ timeout: 5000 });
    return { configured: true, verified: true };
  } catch (error) {
    return {
      configured: true,
      verified: false,
      statusCode: Number(error.http_code || error.statusCode) || null
    };
  }
}

function getCloudinary() {
  if (!configure()) {
    const error = new Error("Image uploads are unavailable because Cloudinary is not configured");
    error.statusCode = 503;
    error.expose = true;
    throw error;
  }
  return cloudinary;
}

function uploadBuffer(buffer, folder) {
  const client = getCloudinary();
  return new Promise((resolve, reject) => {
    const stream = client.uploader.upload_stream(
      {
        folder,
        resource_type: "image",
        allowed_formats: ["jpg", "png", "webp"]
      },
      (error, result) => {
        if (error) {
          const providerStatus = Number(error.http_code || error.statusCode);
          const permissionRejected = providerStatus === 401 || providerStatus === 403;
          const uploadError = new Error(permissionRejected
            ? `Cloudinary rejected the image upload (HTTP ${providerStatus}). Verify the Cloudinary account and upload permissions.`
            : "Cloudinary image upload failed");
          uploadError.statusCode = 502;
          uploadError.expose = permissionRejected;
          uploadError.cause = error;
          reject(uploadError);
        } else {
          resolve(result);
        }
      }
    );
    stream.end(buffer);
  });
}

async function deleteAssets(assets) {
  if (!assets.length || !isConfigured()) return;
  const client = getCloudinary();
  const results = await Promise.allSettled(
    assets
      .filter(asset => asset && asset.public_id)
      .map(asset => client.uploader.destroy(asset.public_id, { resource_type: "image" }))
  );
  results.forEach(result => {
    if (result.status === "rejected") {
      console.error("Cloudinary cleanup failed:", result.reason.name || "Error");
    }
  });
}

module.exports = {
  configure,
  deleteAssets,
  isConfigured,
  uploadBuffer,
  verifyConfiguration
};