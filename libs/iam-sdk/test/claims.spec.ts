import { describe, expect, it } from 'vitest';
import { hasClaim, isValidBareClaim, isValidClaimKey, qualifyClaim } from '../src/claims.js';

describe('sdk hasClaim (mirror of the IdP matcher)', () => {
  it('matches on dot boundaries only', () => {
    expect(hasClaim(['inventory'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products.delete'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory2'], 'inventory.products.delete')).toBe(false); // NOT startsWith
    expect(hasClaim(['inventoryold'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim(['billing.invoices'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim([], 'inventory.products.delete')).toBe(false);
  });

  it('validates claim keys', () => {
    expect(isValidClaimKey('inventory.products.delete')).toBe(true);
    expect(isValidClaimKey('inventory.products')).toBe(true);
    expect(isValidClaimKey('inventory')).toBe(false); // 2–3 segments required
    expect(isValidClaimKey('inventory.products.delete.extra')).toBe(false);
    expect(isValidClaimKey('Inventory.Products')).toBe(false); // lowercase only
  });
});

describe('bare claims (what a client publishes) vs qualified keys (what tokens carry)', () => {
  it('accepts controller/action and nothing else', () => {
    expect(isValidBareClaim('products/delete')).toBe(true);
    expect(isValidBareClaim('products_x/delete_v2')).toBe(true);
    // A namespace prefix is exactly what a client must NOT send.
    expect(isValidBareClaim('inventory.products.delete')).toBe(false);
    expect(isValidBareClaim('inventory/products/delete')).toBe(false); // two slashes
    expect(isValidBareClaim('products')).toBe(false); // no action
    expect(isValidBareClaim('/delete')).toBe(false);
    expect(isValidBareClaim('products/')).toBe(false);
  });

  it('qualifyClaim composes the key the IdP stores', () => {
    expect(qualifyClaim('inventory', 'products/delete')).toBe('inventory.products.delete');
    // The namespace is the caller's (server-side) value — never from the claim.
    expect(qualifyClaim('hr', 'employees/list')).toBe('hr.employees.list');
  });

  it('a bare decorator still matches a qualified token claim after qualification', () => {
    // This is the coupling that @RequireClaim('products/delete') relies on.
    const requiredKey = qualifyClaim('inventory', 'products/delete');
    expect(hasClaim(['inventory.products.delete'], requiredKey)).toBe(true);
    expect(hasClaim(['inventory'], requiredKey)).toBe(true);
    // ...and a client in another namespace cannot satisfy it.
    expect(hasClaim(['hr.employees.list'], requiredKey)).toBe(false);
  });
});
