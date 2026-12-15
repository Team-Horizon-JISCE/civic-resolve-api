const mongoose = require("mongoose");

const wardSchema = new mongoose.Schema({
  district: {
    type: String,
    required: true,
    trim: true
  },
  municipality: {
    type: String,
    required: true,
    trim: true
  },
  wardCode: {
    type: String,
    required: true,
    trim: true
  },
  wardName: {
    type: String,
    required: true,
    trim: true
  },
  wardNumber: {
    type: String,
    required: true,
    trim: true
  },
  area: {
    type: String,
    required: true,
    trim: true
  }
});

wardSchema.index({ wardCode: 1 }, { unique: true, sparse: true });
wardSchema.index({ district: 1, municipality: 1, wardNumber: 1 });

module.exports = mongoose.model("Ward", wardSchema);
