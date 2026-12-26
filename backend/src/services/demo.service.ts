import { randomBytes, randomInt } from 'node:crypto';
import argon2 from 'argon2';
import { withTransaction } from '../database/pool.js';
import { config } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import * as addressRepository from '../repositories/address.repository.js';
import * as demoRepository from '../repositories/demo.repository.js';
import type { NewDemoUser, StoreStaffing } from '../repositories/demo.repository.js';
import * as storeRepository from '../repositories/store.repository.js';
import type { Role } from '../types/auth.js';
import { withRules } from './auth.service.js';

// ---------------------------------------------------------------------------
// Demo mode (DEMO_LOGIN=true): one-tap login as a customer, a store admin or a rider,
// so a visitor can try the whole order flow without registering three accounts.
//
// Every store gets its own random people. What keeps this safe on a public site:
//  - instant login only opens accounts marked is_demo, never a real person's
//  - demo admins belong to ONE store (users.store_id) and can only manage that one
//  - the accounts have no usable password: the hash is of a random secret nobody saw,
//    so there is no shared password in this (public) repository to leak
//  - DEMO_LOGIN=false also ends their open sessions (middleware/authenticate.ts)
// ---------------------------------------------------------------------------

/** How many demo people each store has. */
export const PER_STORE: Record<Role, number> = { customer: 5, admin: 2, rider: 3 };

const FIRST = [
  'Aarav', 'Aditi', 'Ananya', 'Arjun', 'Bhavna', 'Deepak', 'Divya', 'Farhan', 'Gurpreet', 'Harsh', 'Imran', 'Ishita',
  'Jaspreet', 'Joseph', 'Karan', 'Kavya', 'Lakshmi', 'Manish', 'Meera', 'Nandini', 'Neha', 'Nikhil', 'Pooja', 'Pranav',
  'Priya', 'Rahul', 'Ritika', 'Rohan', 'Sana', 'Sandeep', 'Shreya', 'Simran', 'Sneha', 'Suresh', 'Tanvi', 'Varun',
  'Vikram', 'Yash', 'Zoya', 'Mary',
];
const LAST = [
  'Agarwal', 'Ahmed', 'Banerjee', 'Bose', 'Chauhan', 'Das', 'Desai', 'Fernandes', 'Ghosh', 'Gill', 'Gupta', 'Iyer',
  'Jain', 'Joshi', 'Kapoor', 'Khan', 'Kulkarni', 'Kumar', 'Mehta', 'Menon', 'Mishra', 'Nair', 'Patel', 'Pillai',
  'Rao', 'Reddy', 'Saxena', 'Sharma', 'Sheikh', 'Singh', 'Thomas', 'Verma', 'Yadav',
];
const BUILDINGS = [
  'Green View Apartments', 'Lotus Residency', 'Sunrise Towers', 'Shanti Niwas', 'Palm Grove', 'Lake View Heights',
  'Maple Court', 'Gulmohar Enclave',
];

const any = <T>(list: T[]): T => list[randomInt(list.length)];

function randomPerson(store: StoreStaffing, role: Role, taken: Set<string>): NewDemoUser {
  let name: string;
  do name = `${any(FIRST)} ${any(LAST)}`;
  while (taken.has(name)); // no two people with one name at a store
  taken.add(name);
  // .test is reserved (RFC 2606): these addresses can never belong to anyone
  const email = `${name.toLowerCase().replace(' ', '.')}.${randomBytes(4).toString('hex')}@demo.quickkart.test`;
  return { name, email, role, storeId: store.id, phone: `90000${String(randomInt(100_000)).padStart(5, '0')}` };
}

/** A point 0.3 to 3 km from the store, and always well inside its delivery area. */
function pointNear(store: { lat: number; lng: number; radius_km: number }) {
  const km = Math.min(0.3 + Math.random() * 2.7, store.radius_km * 0.8);
  const angle = Math.random() * 2 * Math.PI;
  const kmPerDegree = 111.2; // of latitude; a degree of longitude shrinks towards the poles
  return {
    lat: store.lat + (km * Math.cos(angle)) / kmPerDegree,
    lng: store.lng + (km * Math.sin(angle)) / (kmPerDegree * Math.cos((store.lat * Math.PI) / 180)),
  };
}

/**
 * Tops every store (or just one) up to PER_STORE. Safe to run again and again: a full
 * store is left alone, and one that lost a rider gets a new one. Returns how many people
 * it added. Customers also get a saved address, so checkout works straight away.
 */
export function createMissingAccounts(storeId: number | null = null): Promise<number> {
  return withTransaction(async (db) => {
    await demoRepository.lockCreation(db); // the job and a login could both see "none yet"
    const stores = await demoRepository.listUnderstaffed(db, PER_STORE, storeId);
    if (!stores.length) return 0;

    const people = stores.flatMap((s) => {
      const taken = new Set<string>();
      const missing: Record<Role, number> = {
        customer: PER_STORE.customer - s.customers,
        admin: PER_STORE.admin - s.admins,
        rider: PER_STORE.rider - s.riders,
      };
      return (Object.keys(missing) as Role[]).flatMap((role) =>
        Array.from({ length: Math.max(0, missing[role]) }, () => randomPerson(s, role, taken)),
      );
    });
    const noPassword = await argon2.hash(randomBytes(32)); // hash of a secret that is thrown away
    const added = await demoRepository.insertUsers(db, people, noPassword);

    const byEmail = new Map(people.map((p) => [p.email, p]));
    const byStore = new Map(stores.map((s) => [s.id, s]));
    for (const { id, email } of added) {
      const person = byEmail.get(email)!;
      const store = byStore.get(person.storeId)!;
      if (person.role !== 'customer' || store.lat === null || store.lng === null) continue;
      const point = pointNear({ lat: store.lat, lng: store.lng, radius_km: store.radius_km });
      await addressRepository.insert(db, Number(id), {
        label: 'Home',
        line1: `Flat ${randomInt(1, 10)}0${randomInt(1, 9)}, ${any(BUILDINGS)}`,
        line2: store.address?.split(',')[0] ?? null,
        city: store.city, pincode: store.pincode, phone: person.phone,
        ...point, precise: true, is_default: true,
      });
    }
    return added.length;
  });
}

/**
 * Logs in as a random demo person with this role at this store.
 * `userId` asks for the same person as last time (so a customer finds their order again);
 * it is ignored unless it is a demo account with this role and store.
 * 404 not_found when demo mode is off | 404 store_not_found
 */
export async function demoLogin(input: { role: Role; storeId?: number; userId?: number }) {
  if (!config.DEMO_LOGIN) throw new HttpError(404, 'not_found');
  const storeId = input.storeId ?? (await storeRepository.firstActiveId());
  if (!storeId || !(await storeRepository.exists(storeId))) throw new HttpError(404, 'store_not_found');

  const pick = () => demoRepository.pick(input.role, storeId, input.userId ?? null);
  let found = await pick();
  if (!found) {
    // Brand-new store, or a fresh deploy whose job hasn't run yet: make its people now
    await createMissingAccounts(storeId);
    found = await pick();
  }
  if (!found) throw new HttpError(503, 'demo_not_ready');
  const { token_version, ...user } = found;
  return { user: withRules(user), tokenVersion: token_version };
}
