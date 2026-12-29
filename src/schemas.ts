import { z } from 'zod';

export type Recliner = {
  id: string;
  name: string;
  room?: string;
  ble: { name: string; service: string; characteristic: string; mac?: string };
};

const GENDERS = ['Male', 'Female', 'Other', 'Prefer not to say'] as const;
const CONCERNS = ['Upper back', 'Lower back', 'Neck & shoulders', 'Legs', 'Feet'] as const;

export const emailSchema = z.string().trim().email().max(254).transform(value => value.toLowerCase());

export const requestEmailCodeSchema = z.object({
  email: emailSchema,
  purpose: z.enum(['login', 'register']),
});

export const verifyEmailCodeSchema = z.object({
  email: emailSchema,
  purpose: z.enum(['login', 'register']),
  code: z.string().regex(/^\d{6}$/),
  dataConsent: z.enum(['account-data-v2']).optional(),
}).refine(value => value.purpose !== 'register' || !!value.dataConsent, {
  message: 'Accept the account data notice to create an account.',
  path: ['dataConsent'],
});

export const personalProfileSchema = z.object({
  name: z.string().trim().min(1).max(80),
  gender: z.enum(GENDERS).optional(),
  age: z.number().int().min(0).max(120).optional(),
  heightCm: z.number().int().min(50).max(250).optional(),
  weightKg: z.number().int().min(10).max(300).optional(),
  concerns: z.array(z.enum(CONCERNS)).max(CONCERNS.length),
});
export type PersonalProfile = z.infer<typeof personalProfileSchema>;

const uuidSchema = z.string().regex(/^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
const macSchema = z.string().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i);
const reclinerSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(64),
  room: z.string().trim().min(1).max(64).optional(),
  ble: z.object({
    name: z.string().trim().min(1).max(64),
    service: uuidSchema,
    characteristic: uuidSchema,
    mac: macSchema.optional(),
  }),
});

export function parseRecliners(input: unknown): Recliner[] | undefined {
  if (!Array.isArray(input) || input.length > 100) return undefined;
  const parsed = input.map(value => reclinerSchema.safeParse(value));
  if (parsed.some(item => !item.success)) return undefined;
  const recliners = parsed.map(item => {
    if (!item.success) return undefined;
    return {
      ...item.data,
      ble: {
        ...item.data.ble,
        service: item.data.ble.service.toLowerCase(),
        characteristic: item.data.ble.characteristic.toLowerCase(),
        ...(item.data.ble.mac ? { mac: item.data.ble.mac.toUpperCase() } : {}),
      },
    } as Recliner;
  }).filter(Boolean) as Recliner[];
  if (new Set(recliners.map(recliner => recliner.id)).size !== recliners.length) return undefined;
  return recliners;
}

export const climateStateSchema = z.object({
  target: z.number().int().min(15).max(35),
  resting: z.boolean(),
  safetyLock: z.boolean(),
  displayLinked: z.boolean(),
  phoneInControl: z.boolean(),
  relays: z.tuple([z.boolean(), z.boolean(), z.boolean(), z.boolean()]),
  heatDuty: z.number().int().min(0).max(255),
  coolDuty: z.number().int().min(0).max(255),
  sessionSeconds: z.number().int().min(0).max(65535),
  phaseSeconds: z.number().int().min(0).max(65535),
  timerSeconds: z.number().int().min(0).max(65535),
  timerSupported: z.boolean(),
  legRestSupported: z.boolean(),
  legRest: z.enum(['stopped', 'up', 'down']),
});
export type ClimateState = z.infer<typeof climateStateSchema>;

export function stateSignature(state: ClimateState) {
  return JSON.stringify([
    state.target,
    state.resting,
    state.safetyLock,
    state.displayLinked,
    state.phoneInControl,
    state.relays,
    state.heatDuty,
    state.coolDuty,
    state.timerSupported,
    state.legRestSupported,
    state.legRest,
  ]);
}
