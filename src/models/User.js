const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const userSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        trim: true
    },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true
    },
    phone: {
        type: String,
        required: true
    },
    password: {
        type: String,
        required: true,
        select: false,
        alias: "passwordHash"
    },
    role: {
        type: String,
        enum: [
            "CITIZEN",
            "FIELD_OFFICER",
            "WARD_ADMIN",
            "SUPER_ADMIN",
            "citizen",
            "field_officer",
            "ward_admin",
            "super_admin"
        ],
        set: value => typeof value === "string" ? value.toUpperCase() : value,
        default: "CITIZEN",
        required: true
    },
    department: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Department",
        default: null,
        alias: "departmentId"
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
        immutable: true
    },
    wardId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Ward",
        default: null
    },
    ward: {
        type: String,
        default: null
    },
    isVerified: {
        type: Boolean,
        default: false
    },
    isActive: {
      type: Boolean,
      default: true
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
});

userSchema.pre("save", async function hashPassword() {
    if (!this.isModified("password")) return;
    this.password = await bcrypt.hash(this.password, 12);
});

userSchema.methods.comparePassword = function comparePassword(candidate) {
    return bcrypt.compare(candidate, this.password);
};

module.exports = mongoose.model("User", userSchema);