const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const express = require("express");
const authorizeRoles = require("../src/middleware/rbac");
const { ROLES } = require("../src/config/auth");
const cloudinaryConfig = require("../src/config/cloudinary");
const cloudinarySdk = require("cloudinary").v2;
const Complaint = require("../src/models/Complaint");
const Department = require("../src/models/Department");
const Ward = require("../src/models/Ward");
const Notification = require("../src/models/Notification");
const complaintController = require("../src/controllers/complaintController");
const wardController = require("../src/controllers/wardController");
const adminController = require("../src/controllers/adminController");
const notificationController = require("../src/controllers/notificationController");
const analyticsController = require("../src/controllers/analyticsController");
const upload = require("../src/middleware/upload");
const { hasValidImageSignature } = upload;
const errorHandler = require("../src/middleware/errorHandler");
const app = require("../src/app");
const { complaintQuery, complaintScope } = require("../src/services/authorizationService");
const escalationService = require("../src/services/escalationService");
const cronConfig = require("../src/config/cron");

function invoke(middleware, req) {
  let called = false;
  let error;
  middleware(req, null, nextError => {
    called = true;
    error = nextError;
  });
  return { called, error };
}

function invokeController(controller, req) {
  return new Promise(resolve => {
    controller(req, {}, error => resolve(error));
  });
}

function invokeResponseController(controller, req) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ statusCode: this.statusCode, body });
        return this;
      },
      end() {
        resolve({ statusCode: this.statusCode });
        return this;
      }
    };
    controller(req, res, reject);
  });
}

async function invokeWithAggregate(controller, req, result) {
  const originalAggregate = Complaint.aggregate;
  let pipeline;
  Complaint.aggregate = nextPipeline => {
    pipeline = nextPipeline;
    return { allowDiskUse: async () => result };
  };
  try {
    return {
      response: await invokeResponseController(controller, req),
      pipeline
    };
  } finally {
    Complaint.aggregate = originalAggregate;
  }
}

test("RBAC returns 401 when authentication middleware did not attach a user", () => {
  const result = invoke(authorizeRoles(ROLES.CITIZEN), {});
  assert.equal(result.called, true);
  assert.equal(result.error.statusCode, 401);
});

test("RBAC rejects a citizen from admin-only routes", () => {
  const result = invoke(authorizeRoles(ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN), {
    user: { role: ROLES.CITIZEN }
  });
  assert.equal(result.error.statusCode, 403);
});

test("RBAC accepts one of multiple allowed roles in an array", () => {
  const result = invoke(authorizeRoles([ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN]), {
    user: { role: ROLES.WARD_ADMIN }
  });
  assert.equal(result.called, true);
  assert.equal(result.error, undefined);
});

test("complaint scopes constrain each role to its authorized records", () => {
  const userId = new mongoose.Types.ObjectId();
  const wardId = new mongoose.Types.ObjectId();
  const citizenScope = complaintScope({ _id: userId, role: ROLES.CITIZEN });
  const officerScope = complaintScope({ _id: userId, role: ROLES.FIELD_OFFICER });
  const wardScope = complaintScope({ _id: userId, role: ROLES.WARD_ADMIN, wardId });
  const superAdminScope = complaintScope({ _id: userId, role: ROLES.SUPER_ADMIN });

  assert.equal(citizenScope.reportedBy.toString(), userId.toString());
  assert.equal(officerScope.assignedOfficer.toString(), userId.toString());
  assert.equal(wardScope.wardId.toString(), wardId.toString());
  assert.deepEqual(superAdminScope, {});
});

test("complaint IDs are validated before constructing a resource query", () => {
  const userId = new mongoose.Types.ObjectId();
  assert.throws(
    () => complaintQuery({ _id: userId, role: ROLES.CITIZEN }, "not-an-object-id"),
    error => error.statusCode === 400
  );
});

test("ward admins without a valid trusted ward assignment are denied", () => {
  const userId = new mongoose.Types.ObjectId();
  assert.throws(
    () => complaintScope({ _id: userId, role: ROLES.WARD_ADMIN }),
    error => error.statusCode === 403
  );
});

test("ward list filters are applied and ward results are returned in numeric order", async () => {
  const originalFind = Ward.find;
  const records = [
    { _id: "ward-10", district: "Nadia", municipality: "Kalyani", wardCode: "10", wardNumber: "10", wardName: "Ward 10" },
    { _id: "ward-2", district: "Nadia", municipality: "Kalyani", wardCode: "2", wardNumber: "2", wardName: "Ward 2" }
  ];
  Ward.find = filter => {
    assert.equal(filter.district, "Nadia");
    assert.equal(filter.municipality, "Kalyani");
    return {
      select: () => ({ lean: async () => records })
    };
  };
  try {
    const response = await invokeResponseController(wardController.listWards, {
      query: { district: "Nadia", municipality: "Kalyani" }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.wards.map(ward => ward.wardNumber), ["2", "10"]);
  } finally {
    Ward.find = originalFind;
  }
});

test("ward list rejects invalid location filters", async () => {
  const error = await invokeController(wardController.listWards, {
    query: { district: " " }
  });
  assert.equal(error.statusCode, 400);
});

test("complaint creation rejects non-citizen roles inside the controller", async () => {
  const error = await invokeController(complaintController.createComplaint, {
    user: { role: ROLES.FIELD_OFFICER },
    body: {}
  });
  assert.equal(error.statusCode, 403);
});

test("citizens cannot submit a client-selected tracking ID", async () => {
  const error = await invokeController(complaintController.createComplaint, {
    user: { role: ROLES.CITIZEN },
    body: { trackingId: "CIV-00000000000000000000000000000000" }
  });
  assert.equal(error.statusCode, 400);
});

test("tracking IDs are protected by a sparse unique index for existing records", () => {
  const trackingIndex = Complaint.schema.indexes().find(([keys]) => keys.trackingId === 1);
  assert.ok(trackingIndex);
  assert.equal(trackingIndex[1].unique, true);
  assert.equal(trackingIndex[1].sparse, true);
});

test("notification schema supports titles, read timestamps, and idempotent event indexes", () => {
  assert.ok(Notification.schema.path("user"));
  assert.ok(Notification.schema.path("type"));
  assert.ok(Notification.schema.path("title"));
  assert.ok(Notification.schema.path("message"));
  assert.ok(Notification.schema.path("complaint"));
  assert.ok(Notification.schema.path("readAt"));
  assert.equal(Notification.schema.path("read").options.alias, "isRead");
  assert.equal(Notification.schema.options.timestamps, true);

  const indexes = Notification.schema.indexes();
  assert.ok(indexes.some(([keys]) => keys.user === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys, options]) => keys.eventKey === 1 && options.unique === true));
});

test("notification deletion scopes the lookup to the authenticated recipient", async () => {
  const userId = new mongoose.Types.ObjectId();
  const notificationId = new mongoose.Types.ObjectId();
  const originalFindOneAndDelete = Notification.findOneAndDelete;
  let filter;
  Notification.findOneAndDelete = async query => {
    filter = query;
    return null;
  };
  try {
    const error = await invokeController(notificationController.deleteNotification, {
      user: { _id: userId },
      params: { id: notificationId.toString() }
    });
    assert.equal(error.statusCode, 404);
    assert.equal(filter.user.toString(), userId.toString());
    assert.equal(filter._id.toString(), notificationId.toString());
  } finally {
    Notification.findOneAndDelete = originalFindOneAndDelete;
  }
});

test("marking a notification read cannot find another recipient's record", async () => {
  const userId = new mongoose.Types.ObjectId();
  const notificationId = new mongoose.Types.ObjectId();
  const originalFindOneAndUpdate = Notification.findOneAndUpdate;
  const originalFindOne = Notification.findOne;
  let updateFilter;
  let fallbackFilter;
  Notification.findOneAndUpdate = async query => {
    updateFilter = query;
    return null;
  };
  Notification.findOne = query => {
    fallbackFilter = query;
    return { select: async () => null };
  };
  try {
    const error = await invokeController(notificationController.markNotificationRead, {
      user: { _id: userId },
      params: { id: notificationId.toString() }
    });
    assert.equal(error.statusCode, 404);
    assert.equal(updateFilter.user.toString(), userId.toString());
    assert.equal(fallbackFilter.user.toString(), userId.toString());
    assert.equal(updateFilter._id.toString(), notificationId.toString());
    assert.equal(fallbackFilter._id.toString(), notificationId.toString());
  } finally {
    Notification.findOneAndUpdate = originalFindOneAndUpdate;
    Notification.findOne = originalFindOne;
  }
});

test("notification listing is recipient-scoped and omits recipient account data", async () => {
  const userId = new mongoose.Types.ObjectId();
  const notificationId = new mongoose.Types.ObjectId();
  const complaintId = new mongoose.Types.ObjectId();
  const originalFind = Notification.find;
  const originalCountDocuments = Notification.countDocuments;
  let filter;
  const createdAt = new Date();
  const query = {
    select() { return this; },
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    lean: async () => [{
      _id: notificationId,
      user: new mongoose.Types.ObjectId(),
      type: "status_updated",
      title: "Complaint status updated",
      message: "Complaint status changed.",
      complaint: complaintId,
      read: false,
      readAt: null,
      createdAt,
      updatedAt: createdAt
    }]
  };
  Notification.find = queryFilter => {
    filter = queryFilter;
    return query;
  };
  Notification.countDocuments = async () => 1;
  try {
    const result = await invokeResponseController(notificationController.listNotifications, {
      user: { _id: userId },
      query: {}
    });
    const listed = result.body.notifications[0];
    assert.equal(result.statusCode, 200);
    assert.equal(filter.user.toString(), userId.toString());
    assert.equal(listed._id, notificationId.toString());
    assert.equal(listed.complaintId, complaintId.toString());
    assert.equal(listed.isRead, false);
    assert.equal(Object.prototype.hasOwnProperty.call(listed, "user"), false);
  } finally {
    Notification.find = originalFind;
    Notification.countDocuments = originalCountDocuments;
  }
});

test("analytics overview uses the authenticated citizen scope and returns aggregation totals", async () => {
  const userId = new mongoose.Types.ObjectId();
  const metrics = {
    totalComplaints: 12,
    pendingComplaints: 3,
    resolvedComplaints: 6,
    rejectedComplaints: 1,
    inProgressComplaints: 2
  };
  const { response, pipeline } = await invokeWithAggregate(
    analyticsController.getOverview,
    { user: { _id: userId, role: ROLES.CITIZEN }, query: {} },
    [metrics]
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.scope, ROLES.CITIZEN);
  assert.equal(pipeline[0].$match.reportedBy.toString(), userId.toString());
  assert.deepEqual(response.body.data, metrics);
});

test("monthly trends combine complaint and resolution months in calendar order", async () => {
  const userId = new mongoose.Types.ObjectId();
  const { response, pipeline } = await invokeWithAggregate(
    analyticsController.getMonthlyTrends,
    {
      user: { _id: userId, role: ROLES.FIELD_OFFICER },
      query: { from: "2026-01-01", to: "2026-03-31" }
    },
    [{
      complaints: [{ _id: "2026-01", count: 5 }, { _id: "2026-03", count: 2 }],
      resolved: [{ _id: "2025-12", count: 1 }, { _id: "2026-01", count: 2 }]
    }]
  );
  assert.equal(response.statusCode, 200);
  assert.equal(pipeline[0].$match.assignedOfficer.toString(), userId.toString());
  assert.deepEqual(response.body.data.months, [
    { month: "2025-12", complaintCount: 0, resolvedComplaintCount: 1 },
    { month: "2026-01", complaintCount: 5, resolvedComplaintCount: 2 },
    { month: "2026-03", complaintCount: 2, resolvedComplaintCount: 0 }
  ]);
});

test("ward analytics aggregation is restricted to the authenticated admin ward", async () => {
  const wardId = new mongoose.Types.ObjectId();
  const stats = [{
    wardId,
    wardName: "Central",
    wardNumber: "1",
    totalComplaints: 4,
    pendingComplaints: 1,
    resolvedComplaints: 2,
    rejectedComplaints: 0,
    inProgressComplaints: 1
  }];
  const { response, pipeline } = await invokeWithAggregate(
    analyticsController.getWardWise,
    { user: { _id: new mongoose.Types.ObjectId(), role: ROLES.WARD_ADMIN, wardId }, query: {} },
    stats
  );
  assert.equal(response.statusCode, 200);
  assert.equal(pipeline[0].$match.wardId.toString(), wardId.toString());
  assert.deepEqual(response.body.data.wards, stats);
});

test("department analytics applies the date filter and resolves department names", async () => {
  const departmentId = new mongoose.Types.ObjectId();
  const stats = [{
    departmentId,
    departmentName: "Roads",
    totalComplaints: 7,
    pendingComplaints: 2,
    resolvedComplaints: 4,
    rejectedComplaints: 0,
    inProgressComplaints: 1
  }];
  const { response, pipeline } = await invokeWithAggregate(
    analyticsController.getDepartmentWise,
    {
      user: { _id: new mongoose.Types.ObjectId(), role: ROLES.SUPER_ADMIN },
      query: { from: "2026-01-01", to: "2026-01-31" }
    },
    stats
  );
  const lookup = pipeline.find(stage => stage.$lookup);
  assert.equal(response.statusCode, 200);
  assert.ok(pipeline[0].$match.createdAt.$gte instanceof Date);
  assert.ok(pipeline[0].$match.createdAt.$lte instanceof Date);
  assert.equal(lookup.$lookup.from, Department.collection.name);
  assert.deepEqual(response.body.data.departments, stats);
});

test("SLA performance computes compliance and limits field officers to assigned complaints", async () => {
  const userId = new mongoose.Types.ObjectId();
  const { response, pipeline } = await invokeWithAggregate(
    analyticsController.getSlaPerformance,
    { user: { _id: userId, role: ROLES.FIELD_OFFICER }, query: {} },
    [{
      totalComplaints: 14,
      complaintsWithSla: 12,
      onTimeResolvedComplaints: 9,
      lateResolvedComplaints: 1,
      overdueComplaints: 2
    }]
  );
  assert.equal(response.statusCode, 200);
  assert.equal(pipeline[0].$match.assignedOfficer.toString(), userId.toString());
  assert.equal(response.body.data.slaCompliancePercentage, 90);
  assert.equal(response.body.data.overdueComplaints, 2);
});

test("analytics rejects malformed, reversed, and unsupported date filters before querying", async () => {
  const user = { _id: new mongoose.Types.ObjectId(), role: ROLES.SUPER_ADMIN };
  for (const query of [
    { from: "not-a-date" },
    { from: "2026-03-01", to: "2026-02-01" },
    { month: "2026-01" }
  ]) {
    const error = await invokeController(analyticsController.getOverview, { user, query });
    assert.equal(error.statusCode, 400);
  }
});

test("SLA deadlines use UTC instants and configured resolution hours", () => {
  const start = new Date("2026-01-01T00:00:00.000Z");
  const deadline = escalationService.calculateDeadlineAt(start, 6);
  assert.equal(deadline.toISOString(), "2026-01-01T06:00:00.000Z");
});

test("SLA reminders are sent only inside the configured pre-deadline window", () => {
  const deadline = new Date("2026-01-01T06:00:00.000Z");
  const now = new Date("2026-01-01T05:30:00.000Z");
  assert.equal(escalationService.isReminderDue(deadline, 1, now, null), true);
  assert.equal(escalationService.isReminderDue(deadline, 1, now, now), false);
  assert.equal(escalationService.isReminderDue(deadline, 0, now, null), false);
});

test("SLA escalation selects only a level higher than the already-recorded level", () => {
  const chain = [{ level: 1 }, { level: 3 }, { level: 4 }];
  assert.equal(escalationService.nextEscalationLevel(chain, 1).level, 3);
  assert.equal(escalationService.nextEscalationLevel(chain, 4), null);
});

test("named cron jobs are not scheduled twice and can be stopped", async () => {
  const handler = async () => {};
  const first = cronConfig.schedule("test-sla-job", "*/5 * * * *", handler);
  const duplicate = cronConfig.schedule("test-sla-job", "*/5 * * * *", handler);
  assert.equal(first, duplicate);
  await cronConfig.stop("test-sla-job");
});

test("administrative controllers reject ward admins from SLA configuration", async () => {
  const error = await invokeController(adminController.createSlaRule, {
    user: { role: ROLES.WARD_ADMIN },
    body: {}
  });
  assert.equal(error.statusCode, 403);
});

test("citizens cannot access SLA analytics", async () => {
  const error = await invokeController(analyticsController.getSlaAnalytics, {
    user: { role: ROLES.CITIZEN, _id: new mongoose.Types.ObjectId() }
  });
  assert.equal(error.statusCode, 403);
});

test("staff creation rejects citizens inside the controller", async () => {
  const error = await invokeController(adminController.createStaff, {
    user: { role: ROLES.CITIZEN },
    body: {}
  });
  assert.equal(error.statusCode, 403);
});

test("ward admins cannot create another ward admin", async () => {
  const error = await invokeController(adminController.createStaff, {
    user: { role: ROLES.WARD_ADMIN },
    body: {
      role: ROLES.WARD_ADMIN,
      name: "Other Admin",
      email: "other-admin@example.test",
      phone: "5551234567"
    }
  });
  assert.equal(error.statusCode, 403);
});

test("upload validation checks image signatures rather than trusting MIME labels", () => {
  assert.equal(
    hasValidImageSignature(Buffer.from([0xff, 0xd8, 0xff, 0x00]), "image/jpeg"),
    true
  );
  assert.equal(
    hasValidImageSignature(Buffer.from("not an image"), "image/png"),
    false
  );
});

test("Cloudinary SDK configuration verifies presence and handles failed API checks safely", async () => {
  const keys = ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"];
  const previousValues = new Map(keys.map(key => [key, process.env[key]]));
  const previousSdkConfig = cloudinarySdk.config();
  const previousPing = cloudinarySdk.api.ping;
  const previousUploadStream = cloudinarySdk.uploader.upload_stream;

  try {
    keys.forEach(key => delete process.env[key]);
    assert.equal(cloudinaryConfig.isConfigured(), false);
    assert.equal(cloudinaryConfig.configure(), false);
    assert.deepEqual(await cloudinaryConfig.verifyConfiguration(), {
      configured: false,
      verified: false
    });
    assert.throws(
      () => cloudinaryConfig.uploadBuffer(Buffer.from("unused"), "test"),
      error => error.statusCode === 503 &&
        error.expose === true &&
        error.message === "Image uploads are unavailable because Cloudinary is not configured"
    );

    process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
    process.env.CLOUDINARY_API_KEY = "test-api-key";
    process.env.CLOUDINARY_API_SECRET = "test-api-secret";
    assert.equal(cloudinaryConfig.configure(), true);
    const sdkConfig = cloudinarySdk.config();
    assert.equal(sdkConfig.cloud_name, "test-cloud");
    assert.equal(sdkConfig.api_key, "test-api-key");
    assert.equal(sdkConfig.api_secret, "test-api-secret");
    cloudinarySdk.api.ping = async () => ({ status: "ok" });
    assert.deepEqual(await cloudinaryConfig.verifyConfiguration(), {
      configured: true,
      verified: true
    });
    cloudinarySdk.api.ping = async () => {
      const error = new Error("forbidden");
      error.http_code = 403;
      throw error;
    };
    assert.deepEqual(await cloudinaryConfig.verifyConfiguration(), {
      configured: true,
      verified: false,
      statusCode: 403
    });

    cloudinarySdk.uploader.upload_stream = (options, callback) => ({
      end() {
        callback({ name: "UnexpectedResponse", http_code: 403 });
      }
    });
    await assert.rejects(
      cloudinaryConfig.uploadBuffer(Buffer.from("test"), "test"),
      error => error.statusCode === 502 &&
        error.expose === true &&
        /HTTP 403/.test(error.message) &&
        error.cause.http_code === 403
    );
  } finally {
    keys.forEach(key => {
      if (previousValues.get(key) === undefined) delete process.env[key];
      else process.env[key] = previousValues.get(key);
    });
    cloudinarySdk.api.ping = previousPing;
    cloudinarySdk.uploader.upload_stream = previousUploadStream;
    cloudinarySdk.config(previousSdkConfig);
  }
});

test("image middleware allows photo-free requests and clearly rejects unavailable or invalid uploads", async () => {
  const keys = ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"];
  const previousValues = new Map(keys.map(key => [key, process.env[key]]));
  const previousNodeEnv = process.env.NODE_ENV;
  keys.forEach(key => delete process.env[key]);
  process.env.NODE_ENV = "production";

  const uploadApp = express();
  uploadApp.post("/complaint-images", upload.complaintImages, (req, res) => res.status(204).end());
  uploadApp.use(errorHandler);
  const server = uploadApp.listen(0);

  try {
    await new Promise(resolve => server.once("listening", resolve));
    const url = `http://127.0.0.1:${server.address().port}/complaint-images`;
    const withoutPhoto = new FormData();
    withoutPhoto.append("title", "No-photo complaint");
    const noPhotoResponse = await fetch(url, { method: "POST", body: withoutPhoto });
    assert.equal(noPhotoResponse.status, 204);

    const imageForm = new FormData();
    imageForm.append("images", new Blob([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    ], { type: "image/png" }), "test.png");
    const unavailableResponse = await fetch(url, { method: "POST", body: imageForm });
    assert.equal(unavailableResponse.status, 503);
    assert.equal(
      (await unavailableResponse.json()).message,
      "Image uploads are unavailable because Cloudinary is not configured"
    );

    const invalidForm = new FormData();
    invalidForm.append("images", new Blob(["not an image"], { type: "text/plain" }), "notes.txt");
    const invalidResponse = await fetch(url, { method: "POST", body: invalidForm });
    assert.equal(invalidResponse.status, 400);
    assert.equal((await invalidResponse.json()).message, "Only JPEG, PNG, and WebP images are allowed");
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    keys.forEach(key => {
      if (previousValues.get(key) === undefined) delete process.env[key];
      else process.env[key] = previousValues.get(key);
    });
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test("development error handler logs root causes and Mongo validation details without secrets", () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousConsoleError = console.error;
  const logs = [];
  process.env.NODE_ENV = "development";
  console.error = (...args) => logs.push(args.join(" "));

  function responseRecorder() {
    return {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };
  }

  try {
    const uploadError = new Error("Cloudinary upload failed token=upload-secret");
    uploadError.statusCode = 502;
    uploadError.cause = new Error("Provider rejected api_key=provider-secret");
    const uploadResponse = responseRecorder();
    errorHandler(uploadError, {}, uploadResponse, error => {
      throw error;
    });

    assert.equal(uploadResponse.statusCode, 502);
    assert.match(uploadResponse.body.message, /Provider rejected/);
    assert.match(logs[0], /"statusCode": 502/);
    assert.match(logs[0], /"stack":/);
    assert.match(logs[0], /"cause":/);
    assert.doesNotMatch(logs[0] + JSON.stringify(uploadResponse.body), /upload-secret|provider-secret/);

    const validationError = new mongoose.Error.ValidationError();
    validationError.addError("title", new mongoose.Error.ValidatorError({
      path: "title",
      kind: "required",
      message: "Path `title` is required."
    }));
    const validationResponse = responseRecorder();
    errorHandler(validationError, {}, validationResponse, error => {
      throw error;
    });

    assert.equal(validationResponse.statusCode, 400);
    assert.equal(validationResponse.body.details[0].field, "title");
    assert.match(logs[1], /"mongoValidationErrors":/);
    assert.match(logs[1], /"field": "title"/);
  } finally {
    console.error = previousConsoleError;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test("mounted protected APIs return 401 without authentication", async () => {
  const server = app.listen(0);
  try {
    await new Promise(resolve => server.once("listening", resolve));
    const { port } = server.address();
    const complaintResponse = await fetch(`http://127.0.0.1:${port}/api/complaints`);
    const adminResponse = await fetch(`http://127.0.0.1:${port}/api/admin/sla-rules`);
    const staffResponse = await fetch(`http://127.0.0.1:${port}/api/staff`);
    const slaRulesResponse = await fetch(`http://127.0.0.1:${port}/api/sla/rules`);
    const slaAnalyticsResponse = await fetch(`http://127.0.0.1:${port}/api/sla/analytics`);
    const trackingResponse = await fetch(`http://127.0.0.1:${port}/api/complaints/track/not-a-tracking-id`);
    const wardListResponse = await fetch(`http://127.0.0.1:${port}/api/wards`);
    const notificationResponse = await fetch(`http://127.0.0.1:${port}/api/notifications`);
    const unreadCountResponse = await fetch(`http://127.0.0.1:${port}/api/notifications/unread-count`);
    const readResponse = await fetch(`http://127.0.0.1:${port}/api/notifications/${new mongoose.Types.ObjectId()}/read`, {
      method: "PATCH",
      headers: { Origin: "http://localhost:5173" }
    });
    const readAllResponse = await fetch(`http://127.0.0.1:${port}/api/notifications/read-all`, {
      method: "PATCH",
      headers: { Origin: "http://localhost:5173" }
    });
    const deleteResponse = await fetch(`http://127.0.0.1:${port}/api/notifications/${new mongoose.Types.ObjectId()}`, {
      method: "DELETE",
      headers: { Origin: "http://localhost:5173" }
    });
    const overviewResponse = await fetch(`http://127.0.0.1:${port}/api/analytics/overview`);
    const trendsResponse = await fetch(`http://127.0.0.1:${port}/api/analytics/monthly-trends`);
    const departmentResponse = await fetch(`http://127.0.0.1:${port}/api/analytics/department-wise`);
    const wardResponse = await fetch(`http://127.0.0.1:${port}/api/analytics/ward-wise`);
    const slaPerformanceResponse = await fetch(`http://127.0.0.1:${port}/api/analytics/sla-performance`);
    assert.equal(complaintResponse.status, 401);
    assert.equal(adminResponse.status, 401);
    assert.equal(staffResponse.status, 401);
    assert.equal(slaRulesResponse.status, 401);
    assert.equal(slaAnalyticsResponse.status, 401);
    assert.equal(trackingResponse.status, 400);
    assert.equal(wardListResponse.status, 401);
    assert.equal(notificationResponse.status, 401);
    assert.equal(unreadCountResponse.status, 401);
    assert.equal(readResponse.status, 401);
    assert.equal(readAllResponse.status, 401);
    assert.equal(deleteResponse.status, 401);
    assert.equal(overviewResponse.status, 401);
    assert.equal(trendsResponse.status, 401);
    assert.equal(departmentResponse.status, 401);
    assert.equal(wardResponse.status, 401);
    assert.equal(slaPerformanceResponse.status, 401);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
