import { withTransaction } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import { MAX_ADDRESSES } from '../config/constants.js';
import * as addressRepository from '../repositories/address.repository.js';
import * as userRepository from '../repositories/user.repository.js';
import { pincodePoint } from './location.service.js';
import type { AddressInput, AddressPatch } from '../validators/location.validator.js';

// Saved delivery addresses. Each customer sees and changes only their own.

export function list(userId: number) {
  return addressRepository.listForUser(userId);
}

/** 409 too_many_addresses past the limit. The first address becomes the default. */
export function create(userId: number, input: AddressInput) {
  return withTransaction(async (db) => {
    // Lock this user's row so two "add address" requests can't both pass the limit
    await userRepository.lockForUpdate(db, userId);
    const count = await addressRepository.countForUser(db, userId);
    if (count >= MAX_ADDRESSES) throw new HttpError(409, 'too_many_addresses');

    const gps = input.lat !== undefined && input.lng !== undefined;
    const point = gps ? { lat: input.lat!, lng: input.lng!, precise: true } : await pincodePoint(db, input.pincode);
    const makeDefault = input.isDefault ?? count === 0;
    if (makeDefault) await addressRepository.clearDefault(db, userId);
    return addressRepository.insert(db, userId, {
      label: input.label, line1: input.line1, line2: input.line2, city: input.city, pincode: input.pincode,
      phone: input.phone, lat: point.lat, lng: point.lng, precise: point.precise, is_default: makeDefault,
    });
  });
}

export function update(userId: number, id: number, patch: AddressPatch) {
  return withTransaction(async (db) => {
    const current = await addressRepository.lockOwn(db, id, userId);
    if (!current) throw new HttpError(404, 'address_not_found');
    const changed = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    const next = { ...current, ...changed } as typeof current & Record<string, unknown>;
    if (patch.lat !== undefined && patch.lng !== undefined) {
      next.precise = true; // fresh GPS fix
    } else if (patch.pincode && patch.pincode !== current.pincode) {
      // A new pincode without new GPS coordinates moves the point to that pincode's centre
      const p = await pincodePoint(db, patch.pincode);
      Object.assign(next, { lat: p.lat, lng: p.lng, precise: p.precise });
    }
    if (patch.isDefault) await addressRepository.clearDefault(db, userId);
    return addressRepository.update(db, id, userId, {
      label: next.label, line1: next.line1, line2: next.line2, city: next.city, pincode: next.pincode,
      phone: next.phone, lat: next.lat, lng: next.lng, precise: next.precise,
      is_default: patch.isDefault ?? current.is_default,
    });
  });
}

/** Past orders keep their own copy of the address. */
export function remove(userId: number, id: number) {
  return withTransaction(async (db) => {
    const deleted = await addressRepository.deleteOwn(db, id, userId);
    if (!deleted) throw new HttpError(404, 'address_not_found');
    // Promote the newest remaining address so there's still a default
    if (deleted.is_default) await addressRepository.promoteNewestToDefault(db, userId);
  });
}
