const mongoose = require("mongoose");

const wardSchema = new mongoose.Schema({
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

module.exports = mongoose.model("Ward", wardSchema);
