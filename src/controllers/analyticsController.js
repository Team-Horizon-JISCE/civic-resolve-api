const Complaint = require("../models/Complaint");
const Department = require("../models/Department");
const Ward = require("../models/Ward");
const {
  authorizationError,
  complaintScope
} = require("../services/authorizationService");
const { ROLES } = require("../config/auth");

const RESOLVED_STATUSES = ["resolved", "closed"];
const TERMINAL_STATUSES = ["resolved", "closed", "rejected"];
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;
const DATE_QUERY_KEYS = new Set(["from", "to", "startDate", "endDate"]);

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseDate(value, label, isEndDate) {
  if (typeof value !== "string" || value.length > 40) {
    throw authorizationError(400, `${label} must be a valid ISO date or date-time`);
  }

  let date;
  if (DATE_ONLY_PATTERN.test(value)) {
    date = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw authorizationError(400, `${label} must be a valid ISO date`);
    }
    if (isEndDate) date = new Date(date.getTime() + 24 * 60 * 60 * 1000 - 1);
    return date;
  }

  if (!ISO_DATE_TIME_PATTERN.test(value)) {
    throw authorizationError(400, `${label} must be a valid ISO date or date-time`);
  }
  const datePart = value.slice(0, 10);
  const calendarDate = new Date(`${datePart}T00:00:00.000Z`);
  date = new Date(value);
  if (
    Number.isNaN(date.getTime()) ||
    calendarDate.toISOString().slice(0, 10) !== datePart
  ) {
    throw authorizationError(400, `${label} must be a valid ISO date or date-time`);
  }
  return date;
}

function getDateParameter(query, primaryName, aliasName) {
  if (query[primaryName] !== undefined && query[aliasName] !== undefined) {
    throw authorizationError(400, `Use either ${primaryName} or ${aliasName}, not both`);
  }
  return query[primaryName] === undefined ? query[aliasName] : query[primaryName];
}

function parseDateRange(query = {}) {
  const unknownKeys = Object.keys(query).filter(key => !DATE_QUERY_KEYS.has(key));
  if (unknownKeys.length) {
    throw authorizationError(400, `Unsupported query parameter: ${unknownKeys[0]}`);
  }

  const fromValue = getDateParameter(query, "from", "startDate");
  const toValue = getDateParameter(query, "to", "endDate");
  const from = fromValue === undefined ? null : parseDate(fromValue, "from", false);
  const to = toValue === undefined ? null : parseDate(toValue, "to", true);
  if (from && to && from > to) {
    throw authorizationError(400, "from must be earlier than or equal to to");
  }
  return { from, to };
}

function getAnalyticsContext(req) {
  const scope = complaintScope(req.user);
  const role = typeof req.user.role === "string" ? req.user.role.toUpperCase() : "";
  return {
    scope,
    role,
    dateRange: parseDateRange(req.query || {})
  };
}

function matchByCreatedAt(scope, dateRange) {
  const match = { ...scope };
  if (dateRange.from || dateRange.to) {
    match.createdAt = {};
    if (dateRange.from) match.createdAt.$gte = dateRange.from;
    if (dateRange.to) match.createdAt.$lte = dateRange.to;
  }
  return match;
}

function dateRangeResponse(dateRange) {
  return {
    from: dateRange.from ? dateRange.from.toISOString() : null,
    to: dateRange.to ? dateRange.to.toISOString() : null
  };
}

function resolutionDateExpression() {
  const resolutionDates = {
    $map: {
      input: {
        $filter: {
          input: { $ifNull: ["$statusHistory", []] },
          as: "event",
          cond: { $eq: ["$$event.newStatus", "resolved"] }
        }
      },
      as: "event",
      in: "$$event.changedAt"
    }
  };
  return {
    $ifNull: [
      "$resolvedAt",
      { $arrayElemAt: [resolutionDates, -1] }
    ]
  };
}

function runAggregation(pipeline) {
  return Complaint.aggregate(pipeline).allowDiskUse(true);
}

function zeroOverview() {
  return {
    totalComplaints: 0,
    pendingComplaints: 0,
    resolvedComplaints: 0,
    rejectedComplaints: 0,
    inProgressComplaints: 0
  };
}

exports.getOverview = asyncRoute(async (req, res) => {
  const { scope, role, dateRange } = getAnalyticsContext(req);
  const [totals] = await runAggregation([
    { $match: matchByCreatedAt(scope, dateRange) },
    {
      $group: {
        _id: null,
        totalComplaints: { $sum: 1 },
        pendingComplaints: {
          $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] }
        },
        resolvedComplaints: {
          $sum: { $cond: [{ $in: ["$status", RESOLVED_STATUSES] }, 1, 0] }
        },
        rejectedComplaints: {
          $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] }
        },
        inProgressComplaints: {
          $sum: { $cond: [{ $eq: ["$status", "in_progress"] }, 1, 0] }
        }
      }
    },
    {
      $project: {
        _id: 0,
        totalComplaints: 1,
        pendingComplaints: 1,
        resolvedComplaints: 1,
        rejectedComplaints: 1,
        inProgressComplaints: 1
      }
    }
  ]);
  return res.status(200).json({
    success: true,
    scope: role,
    dateRange: dateRangeResponse(dateRange),
    data: totals || zeroOverview()
  });
});

function dateMatch(field, dateRange) {
  const bounds = {};
  if (dateRange.from) bounds.$gte = dateRange.from;
  if (dateRange.to) bounds.$lte = dateRange.to;
  return Object.keys(bounds).length ? { [field]: bounds } : null;
}

function mergeMonthlyTrends(result) {
  const months = new Map();
  for (const entry of result.complaints || []) {
    months.set(entry._id, {
      month: entry._id,
      complaintCount: entry.count,
      resolvedComplaintCount: 0
    });
  }
  for (const entry of result.resolved || []) {
    const month = months.get(entry._id) || {
      month: entry._id,
      complaintCount: 0,
      resolvedComplaintCount: 0
    };
    month.resolvedComplaintCount = entry.count;
    months.set(entry._id, month);
  }
  return [...months.values()].sort((left, right) => left.month.localeCompare(right.month));
}

exports.getMonthlyTrends = asyncRoute(async (req, res) => {
  const { scope, role, dateRange } = getAnalyticsContext(req);
  const createdDateMatch = dateMatch("createdAt", dateRange);
  const resolvedDateMatch = dateMatch("resolutionDate", dateRange);
  const [result] = await runAggregation([
    { $match: scope },
    { $addFields: { resolutionDate: resolutionDateExpression() } },
    {
      $facet: {
        complaints: [
          ...(createdDateMatch ? [{ $match: createdDateMatch }] : []),
          {
            $group: {
              _id: {
                $dateToString: {
                  format: "%Y-%m",
                  date: "$createdAt",
                  timezone: "UTC"
                }
              },
              count: { $sum: 1 }
            }
          }
        ],
        resolved: [
          {
            $match: {
              status: { $in: RESOLVED_STATUSES },
              resolutionDate: { $ne: null }
            }
          },
          ...(resolvedDateMatch ? [{ $match: resolvedDateMatch }] : []),
          {
            $group: {
              _id: {
                $dateToString: {
                  format: "%Y-%m",
                  date: "$resolutionDate",
                  timezone: "UTC"
                }
              },
              count: { $sum: 1 }
            }
          }
        ]
      }
    }
  ]);
  return res.status(200).json({
    success: true,
    scope: role,
    dateRange: dateRangeResponse(dateRange),
    data: { months: mergeMonthlyTrends(result || {}) }
  });
});

function locationStatsPipeline(match, groupField, lookupCollection, locationProjection, sortField) {
  return [
    { $match: match },
    {
      $group: {
        _id: groupField,
        totalComplaints: { $sum: 1 },
        pendingComplaints: {
          $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] }
        },
        resolvedComplaints: {
          $sum: { $cond: [{ $in: ["$status", RESOLVED_STATUSES] }, 1, 0] }
        },
        rejectedComplaints: {
          $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] }
        },
        inProgressComplaints: {
          $sum: { $cond: [{ $eq: ["$status", "in_progress"] }, 1, 0] }
        }
      }
    },
    {
      $lookup: {
        from: lookupCollection,
        localField: "_id",
        foreignField: "_id",
        as: "location"
      }
    },
    { $unwind: { path: "$location", preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0,
        ...locationProjection,
        totalComplaints: 1,
        pendingComplaints: 1,
        resolvedComplaints: 1,
        rejectedComplaints: 1,
        inProgressComplaints: 1
      }
    },
    { $sort: { totalComplaints: -1, [sortField]: 1 } }
  ];
}

exports.getDepartmentWise = asyncRoute(async (req, res) => {
  const { scope, role, dateRange } = getAnalyticsContext(req);
  const departments = await runAggregation(
    locationStatsPipeline(
      matchByCreatedAt(scope, dateRange),
      "$assignedDepartment",
      Department.collection.name,
      {
        departmentId: "$_id",
        departmentName: { $ifNull: ["$location.name", "Unassigned"] }
      },
      "departmentName"
    )
  );
  return res.status(200).json({
    success: true,
    scope: role,
    dateRange: dateRangeResponse(dateRange),
    data: { departments: departments || [] }
  });
});

exports.getWardWise = asyncRoute(async (req, res) => {
  const { scope, role, dateRange } = getAnalyticsContext(req);
  const wards = await runAggregation(
    locationStatsPipeline(
      matchByCreatedAt(scope, dateRange),
      "$wardId",
      Ward.collection.name,
      {
        wardId: "$_id",
        wardName: { $ifNull: ["$location.wardName", "Unassigned"] },
        wardNumber: { $ifNull: ["$location.wardNumber", null] }
      },
      "wardName"
    )
  );
  return res.status(200).json({
    success: true,
    scope: role,
    dateRange: dateRangeResponse(dateRange),
    data: { wards: wards || [] }
  });
});

exports.getSlaPerformance = asyncRoute(async (req, res) => {
  const { scope, role, dateRange } = getAnalyticsContext(req);
  const now = new Date();
  const resolvedWithDeadline = {
    $and: [
      { $in: ["$status", RESOLVED_STATUSES] },
      { $ne: ["$resolutionDate", null] },
      { $ne: ["$slaDeadline", null] }
    ]
  };
  const [totals] = await runAggregation([
    { $match: matchByCreatedAt(scope, dateRange) },
    { $addFields: { resolutionDate: resolutionDateExpression() } },
    {
      $group: {
        _id: null,
        totalComplaints: { $sum: 1 },
        complaintsWithSla: {
          $sum: { $cond: [{ $ne: ["$slaDeadline", null] }, 1, 0] }
        },
        onTimeResolvedComplaints: {
          $sum: {
            $cond: [
              { $and: [resolvedWithDeadline, { $lte: ["$resolutionDate", "$slaDeadline"] }] },
              1,
              0
            ]
          }
        },
        lateResolvedComplaints: {
          $sum: {
            $cond: [
              { $and: [resolvedWithDeadline, { $gt: ["$resolutionDate", "$slaDeadline"] }] },
              1,
              0
            ]
          }
        },
        overdueComplaints: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $not: [{ $in: ["$status", TERMINAL_STATUSES] }] },
                  { $ne: ["$slaDeadline", null] },
                  { $lt: ["$slaDeadline", now] }
                ]
              },
              1,
              0
            ]
          }
        }
      }
    },
    {
      $project: {
        _id: 0,
        totalComplaints: 1,
        complaintsWithSla: 1,
        onTimeResolvedComplaints: 1,
        lateResolvedComplaints: 1,
        overdueComplaints: 1
      }
    }
  ]);
  const data = totals || {
    totalComplaints: 0,
    complaintsWithSla: 0,
    onTimeResolvedComplaints: 0,
    lateResolvedComplaints: 0,
    overdueComplaints: 0
  };
  const resolvedWithSla = data.onTimeResolvedComplaints + data.lateResolvedComplaints;
  return res.status(200).json({
    success: true,
    scope: role,
    dateRange: dateRangeResponse(dateRange),
    data: {
      ...data,
      resolvedWithSla,
      slaCompliancePercentage: resolvedWithSla
        ? Math.round((data.onTimeResolvedComplaints / resolvedWithSla) * 10000) / 100
        : 0
    }
  });
});

exports.getSummary = asyncRoute(async (req, res) => {
  const scope = complaintScope(req.user);
  const [result] = await Complaint.aggregate([
    { $match: scope },
    {
      $facet: {
        byStatus: [
          { $group: { _id: "$status", count: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ],
        byPriority: [
          { $group: { _id: "$priority", count: { $sum: 1 } } },
          { $sort: { _id: 1 } }
        ],
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              averageRating: { $avg: "$citizenRating.score" }
            }
          },
          { $project: { _id: 0, total: 1, averageRating: 1 } }
        ]
      }
    }
  ]);

  return res.status(200).json({
    success: true,
    scope: req.user.role.toUpperCase(),
    total: result?.totals[0]?.total || 0,
    averageRating: result?.totals[0]?.averageRating ?? null,
    byStatus: result?.byStatus || [],
    byPriority: result?.byPriority || []
  });
});

exports.getSlaAnalytics = asyncRoute(async (req, res) => {
  const role = typeof req.user.role === "string" ? req.user.role.toUpperCase() : "";
  if (![ROLES.WARD_ADMIN, ROLES.SUPER_ADMIN].includes(role)) {
    throw authorizationError(403, "You are not authorized to view SLA analytics");
  }

  const now = new Date();
  const scope = complaintScope(req.user);
  const resolutionDates = {
    $map: {
      input: {
        $filter: {
          input: { $ifNull: ["$statusHistory", []] },
          as: "event",
          cond: { $eq: ["$$event.newStatus", "resolved"] }
        }
      },
      as: "event",
      in: "$$event.changedAt"
    }
  };
  const resolutionCount = {
    $cond: [
      {
        $gt: [
          { $size: { $ifNull: ["$escalationHistory", []] } },
          0
        ]
      },
      { $size: { $ifNull: ["$escalationHistory", []] } },
      { $ifNull: ["$escalationLevel", 0] }
    ]
  };
  const hasResolvedDeadline = {
    $and: [
      { $in: ["$status", ["resolved", "closed"]] },
      { $ne: ["$resolutionDate", null] },
      { $ne: ["$slaDeadline", null] }
    ]
  };

  const [result] = await Complaint.aggregate([
    { $match: scope },
    {
      $addFields: {
        resolutionDate: {
          $ifNull: [
            "$resolvedAt",
            { $arrayElemAt: [resolutionDates, -1] }
          ]
        }
      }
    },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              total: { $sum: 1 },
              resolvedWithinSla: {
                $sum: {
                  $cond: [
                    { $and: [hasResolvedDeadline, { $lte: ["$resolutionDate", "$slaDeadline"] }] },
                    1,
                    0
                  ]
                }
              },
              resolvedAfterSla: {
                $sum: {
                  $cond: [
                    { $and: [hasResolvedDeadline, { $gt: ["$resolutionDate", "$slaDeadline"] }] },
                    1,
                    0
                  ]
                }
              },
              currentlyOverdue: {
                $sum: {
                  $cond: [
                    {
                      $and: [
                        { $not: [{ $in: ["$status", ["resolved", "closed", "rejected"]] }] },
                        { $ne: ["$slaDeadline", null] },
                        { $lt: ["$slaDeadline", now] }
                      ]
                    },
                    1,
                    0
                  ]
                }
              }
            }
          },
          { $project: { _id: 0, total: 1, resolvedWithinSla: 1, resolvedAfterSla: 1, currentlyOverdue: 1 } }
        ],
        escalationsByDepartment: [
          { $group: { _id: "$assignedDepartment", count: { $sum: resolutionCount } } },
          { $match: { count: { $gt: 0 } } },
          {
            $lookup: {
              from: Department.collection.name,
              localField: "_id",
              foreignField: "_id",
              as: "department"
            }
          },
          { $unwind: { path: "$department", preserveNullAndEmptyArrays: true } },
          {
            $project: {
              _id: 0,
              departmentId: "$_id",
              departmentName: { $ifNull: ["$department.name", null] },
              escalationCount: "$count"
            }
          },
          { $sort: { escalationCount: -1 } }
        ],
        escalationsByWard: [
          { $group: { _id: "$wardId", count: { $sum: resolutionCount } } },
          { $match: { count: { $gt: 0 } } },
          {
            $lookup: {
              from: Ward.collection.name,
              localField: "_id",
              foreignField: "_id",
              as: "ward"
            }
          },
          { $unwind: { path: "$ward", preserveNullAndEmptyArrays: true } },
          {
            $project: {
              _id: 0,
              wardId: "$_id",
              wardName: { $ifNull: ["$ward.wardName", null] },
              escalationCount: "$count"
            }
          },
          { $sort: { escalationCount: -1 } }
        ]
      }
    }
  ]).allowDiskUse(true);

  const totals = result && result.totals && result.totals[0]
    ? result.totals[0]
    : { total: 0, resolvedWithinSla: 0, resolvedAfterSla: 0, currentlyOverdue: 0 };
  const resolvedWithDeadline = totals.resolvedWithinSla + totals.resolvedAfterSla;
  return res.status(200).json({
    success: true,
    scope: role,
    totalComplaints: totals.total,
    resolvedWithinSla: totals.resolvedWithinSla,
    resolvedAfterSla: totals.resolvedAfterSla,
    currentlyOverdue: totals.currentlyOverdue,
    slaCompliancePercentage: resolvedWithDeadline
      ? Math.round((totals.resolvedWithinSla / resolvedWithDeadline) * 10000) / 100
      : 0,
    escalationsByDepartment: result ? result.escalationsByDepartment : [],
    escalationsByWard: result ? result.escalationsByWard : []
  });
});
