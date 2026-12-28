import { describe, expect, it } from 'vitest';
import { qualifyClientName } from './client-name.js';

describe('qualifyClientName', () => {
  it('prefixes a bare name with the namespace and separator', () => {
    expect(qualifyClientName('sales', 'admin')).toBe('sales_admin');
    expect(qualifyClientName('client1namespace', 'admin')).toBe('client1namespace_admin');
  });

  it('does not double-prefix a name that already carries the namespace', () => {
    expect(qualifyClientName('sales', 'sales_admin')).toBe('sales_admin');
    expect(qualifyClientName('sales', 'sales_sales_admin')).toBe('sales_sales_admin');
  });

  it('only treats a full `<namespace>_` prefix as already qualified', () => {
    expect(qualifyClientName('sales', 'sales-admin')).toBe('sales_sales-admin');
    expect(qualifyClientName('sales', 'sales2_admin')).toBe('sales_sales2_admin');
    expect(qualifyClientName('sale', 'sales_admin')).toBe('sale_sales_admin');
  });

  it('trims surrounding whitespace and leaves empty names untouched', () => {
    expect(qualifyClientName(' sales ', ' admin ')).toBe('sales_admin');
    expect(qualifyClientName('sales', '')).toBe('');
    expect(qualifyClientName('', 'admin')).toBe('admin');
  });
});
