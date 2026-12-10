const mongoose = require("mongoose");

const complaintHistorySchema = new mongoose.Schema({
  complaintId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Complaint",
    required: true,
    index: true
  },
  changedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  oldStatus: {
    type: String,
    default: null
  },
  newStatus: {
    type: String,
    required: true
  },
  remarks: {
    type: String,
    trim: true,
    default: ""
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model("ComplaintHistory", complaintHistorySchema);
