import { z } from 'zod';
import { DomainError, hasRole, type Actor } from './model.js';

export const provinces = ['Eastern Cape','Free State','Gauteng','KwaZulu-Natal','Limpopo','Mpumalanga','Northern Cape','North West','Western Cape'] as const;
export const customerDetailsSchema = z.object({
  customerType: z.enum(['Private','Business','SLA Retainer','Other']).optional(),
  contactPerson: z.string().trim().max(160).optional(),
  province: z.enum(provinces).optional(),
  deliveryAddress: z.string().trim().max(500).optional(),
  billingAddress: z.string().trim().max(500).optional(),
  status: z.enum(['Lead','Active','Inactive']).optional(),
  followUpDate: z.union([z.iso.date(),z.literal('')]).optional(),
  notes: z.string().trim().max(2000).optional()
}).strict();
export const customerSchema = z.object({
  name: z.string().trim().min(1).max(160),
  email: z.union([z.email(), z.literal('')]),
  phone: z.string().trim().max(40),
  kind: z.enum(['Individual', 'Business']),
  ...customerDetailsSchema.shape
}).strict().refine(c => Boolean(c.email || c.phone), { message: 'Provide an email or telephone number.' });
export type CustomerInput = z.infer<typeof customerSchema>;
export type Customer = CustomerInput & {
  id: string; tenantId: string; ownerId: string;
  createdAt: string; updatedAt: string; version: number;
};
export function canSeeCustomer(actor: Actor, customer: Customer): boolean {
  return actor.tid === customer.tenantId &&
    (actor.oid === customer.ownerId || hasRole(actor, 'Manager', 'Admin'));
}
export function createCustomer(input: unknown, actor: Actor, id: string, now = new Date().toISOString()): Customer {
  if (!hasRole(actor, 'SalesRep', 'Manager', 'Admin')) throw new DomainError(403, 'Sales access is required.');
  return { ...customerSchema.parse(input), id, tenantId: actor.tid, ownerId: actor.oid, createdAt: now, updatedAt: now, version: 1 };
}
export function lookupCustomers(customers: readonly Customer[], actor: Actor, query: string): Customer[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return customers.filter(c => canSeeCustomer(actor, c) &&
    [c.name, c.email, c.phone].some(value => value.toLowerCase().includes(q)));
}

