require("dotenv").config();

const mongoose = require("mongoose");
const Ward = require("../models/Ward");

const WARD_ROWS = [
  ["67263", "Kalyani (M) - Ward No.1"],
  ["67264", "Kalyani (M) - Ward No.2"],
  ["67265", "Kalyani (M) - Ward No.3"],
  ["67266", "Kalyani (M) - Ward No.4"],
  ["67267", "Kalyani (M) - Ward No.5"],
  ["67268", "Kalyani (M) - Ward No.6"],
  ["67269", "Kalyani (M) - Ward No.7"],
  ["67270", "Kalyani (M) - Ward No.8"],
  ["67271", "Kalyani (M) - Ward No.9"],
  ["67272", "Kalyani (M) - Ward No.10"],
  ["67273", "Kalyani (M) - Ward No.11"],
  ["67274", "Kalyani (M) - Ward No.12"],
  ["67275", "Kalyani (M) - Ward No.13"],
  ["67276", "Kalyani (M) - Ward No.14"],
  ["67277", "Kalyani (M) - Ward No.15"],
  ["67278", "Kalyani (M) - Ward No.16"],
  ["67279", "Kalyani (M) - Ward No.17"],
  ["67280", "Kalyani (M) - Ward No.18"],
  ["67281", "Kalyani (M) - Ward No.19"],
  ["67306", "Kanchrapara (OG) - Ward No.20"],
  ["2897644", "Kalyani (M) - Ward No.21"]
];

const DISTRICT_BY_MUNICIPALITY = {
  Kalyani: "Nadia",
  Kanchrapara: "North 24 Parganas"
};

async function seedWards() {
  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is required to seed Ward data");
  }
  await mongoose.connect(process.env.MONGO_URI);

  for (const [wardCode, wardName] of WARD_ROWS) {
    const match = wardName.match(/^(.+?) \((?:M|OG)\) - Ward No\.(\d+)$/);
    if (!match) throw new Error("Ward data contains an invalid name or number");

    const municipality = match[1];
    const district = DISTRICT_BY_MUNICIPALITY[municipality];
    if (!district) throw new Error("Ward data contains an unknown municipality");

    const ward = {
      district,
      municipality,
      wardCode,
      wardNumber: match[2],
      wardName,
      area: municipality
    };
    const existing = await Ward.findOne({
      $or: [{ wardCode }, { wardName }]
    }).select("_id");
    const filter = existing ? { _id: existing._id } : { wardCode };
    await Ward.updateOne(filter, { $set: ward }, { upsert: true, runValidators: true });
  }
}

seedWards()
  .then(() => {
    console.log(`Seeded ${WARD_ROWS.length} Ward records`);
  })
  .catch(error => {
    console.error(`Ward data seeding failed (${error.name || "Error"})`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
