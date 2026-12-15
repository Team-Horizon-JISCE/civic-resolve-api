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
  eventType: {
    type: String,
    enum: [
      "submitted",
      "department_assigned",
      "assigned",
      "status_changed",
      "resolution_completed",
      "resolution_proof_uploaded",
      "citizen_rated",
      "sla_warning",
      "sla_escalation"
    ],
    default: "status_changed"
  },
  metadata: {
    type: mongoose.Schema.Types.Mixed,
    default: undefined
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model("ComplaintHistory", complaintHistorySchema);
