// A person who logs in. Belongs to one company, has one role and a list of
// units they may work in. The password hash is never returned by the API.

const { Schema, model } = require('mongoose');
const tenantScope = require('./plugins/tenantScope');
const { ROLES } = require('../config/permissions');

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: 'viewer' },
    // Business units this user may work in. Admins implicitly see every unit.
    units: [{ type: Schema.Types.ObjectId, ref: 'BusinessUnit' }],
    // Stage 9: whole brands this user may work in - every unit of the brand,
    // including units added to it later. Added to `units` on every request
    // (see middleware/auth.js), never stored there.
    brands: [{ type: Schema.Types.ObjectId, ref: 'Brand' }],
    active: { type: Boolean, default: true },
    lastLoginAt: Date,
    // Tokens issued before this moment stop working, so changing or resetting
    // a password logs the account out everywhere else.
    passwordChangedAt: Date,
    // Set when someone else chose the password (owner set-up, admin invite or
    // admin reset). The API only allows "change password" until it is changed.
    mustChangePassword: { type: Boolean, default: false },
    // Only the SHA-256 of the emailed token is stored - see security/crypto.js.
    passwordReset: {
      type: new Schema({ tokenHash: String, expiresAt: Date }, { _id: false }),
      select: false,
    },
  },
  { timestamps: true },
);

userSchema.set('toJSON', {
  transform: (_doc, ret) => {
    delete ret.passwordHash;
    delete ret.passwordReset;
    delete ret.__v;
    return ret;
  },
});

userSchema.index({ 'passwordReset.tokenHash': 1 }, { sparse: true });

userSchema.plugin(tenantScope);

module.exports = model('User', userSchema);
