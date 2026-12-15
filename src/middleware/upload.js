const multer = require("multer");
const { isConfigured } = require("../config/cloudinary");

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_IMAGE_COUNT = 5;
const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function uploadError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.expose = true;
  return error;
}

function hasValidImageSignature(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer)) return false;
  if (mimeType === "image/jpeg") {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === "image/png") {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (mimeType === "image/webp") {
    return buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

function createImageParser(fieldName, maxCount, single) {
  const parser = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_SIZE, files: MAX_IMAGE_COUNT },
    fileFilter(req, file, callback) {
      if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        return callback(uploadError(400, "Only JPEG, PNG, and WebP images are allowed"));
      }
      return callback(null, true);
    }
  });
  const parse = single ? parser.single(fieldName) : parser.array(fieldName, maxCount);

  return (req, res, next) => {
    parse(req, res, error => {
      if (error) {
        if (error instanceof multer.MulterError) {
          error.statusCode = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
          error.message = error.code === "LIMIT_FILE_SIZE"
            ? "Image files must be 5 MB or smaller"
            : "Invalid image upload";
        }
        return next(error);
      }

      const files = single ? (req.file ? [req.file] : []) : (req.files || []);
      if (files.some(file => !hasValidImageSignature(file.buffer, file.mimetype))) {
        return next(uploadError(400, "The uploaded file content is not a valid supported image"));
      }
      if (files.length && !isConfigured()) {
        return next(uploadError(503, "Image uploads are unavailable because Cloudinary is not configured"));
      }
      return next();
    });
  };
}

module.exports = {
  complaintImages: createImageParser("images", MAX_IMAGE_COUNT, false),
  resolutionProof: createImageParser("proof", 1, true),
  hasValidImageSignature
};