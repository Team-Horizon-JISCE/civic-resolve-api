const Ward = require("../models/Ward");
const { authorizationError } = require("../services/authorizationService");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function queryText(value, field) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 100) {
    throw authorizationError(400, `${field} must be a non-empty string of at most 100 characters`);
  }
  return value.trim();
}

exports.listWards = asyncRoute(async (req, res) => {
  const filter = {
    district: { $type: "string", $ne: "" },
    municipality: { $type: "string", $ne: "" },
    wardCode: { $type: "string", $ne: "" },
    wardNumber: { $type: "string", $ne: "" },
    wardName: { $type: "string", $ne: "" }
  };
  if (req.query.district !== undefined) {
    filter.district = queryText(req.query.district, "district");
  }
  if (req.query.municipality !== undefined) {
    filter.municipality = queryText(req.query.municipality, "municipality");
  }

  const wards = await Ward.find(filter)
    .select("_id district municipality wardCode wardNumber wardName")
    .lean();
  wards.sort((left, right) =>
    left.district.localeCompare(right.district) ||
    left.municipality.localeCompare(right.municipality) ||
    Number(left.wardNumber) - Number(right.wardNumber)
  );
  return res.status(200).json({ success: true, wards });
});
