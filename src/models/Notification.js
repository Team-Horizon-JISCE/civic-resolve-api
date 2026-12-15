const mongoose = require("mongoose");

const notificationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      alias: "userId"
    },

    complaint: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Complaint",
      default: null
    },

    type: {
      type: String,
      enum: [
        "complaint_created",
        "complaint_assigned",
        "status_updated",
        "sla_warning",
        "sla_breached",
        "complaint_escalated",
        "complaint_resolved",
        "duplicate_flagged",
        "staff_created"
      ],
      required: true
    },

    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      default: "Notification"
    },

    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500
    },

    read: {
      type: Boolean,
      default: false,
      alias: "isRead"
    },

    readAt: {
      type: Date,
      default: null
    },

    eventKey: {
      type: String,
      trim: true,
      maxlength: 250
    }
  },

  {
    timestamps: true
  }
);

notificationSchema.index({
  user: 1,
  read: 1,
  createdAt: -1
});

notificationSchema.index({
  user: 1,
  createdAt: -1
});

notificationSchema.index(
  { eventKey: 1 },
  { unique: true, partialFilterExpression: { eventKey: { $type: "string" } } }
);

module.exports = mongoose.model(
  "Notification",
  notificationSchema
);