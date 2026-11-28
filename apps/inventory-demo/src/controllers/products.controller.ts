import { Body, Controller, Delete, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { RequireClaim, IamGuard, type IamRequest } from '@idp/iam-sdk';

/**
 * Business routes — the ONLY authorization code on this service is the
 * @RequireClaim key on each handler. The catalog scanner publishes these
 * to the IdP at bootstrap; new keys land pending until an admin approves.
 */
@Controller('products')
@UseGuards(IamGuard)
export class ProductsController {
  private readonly products = new Map<string, { sku: string; name: string; stock: number }>([
    ['SKU-1', { sku: 'SKU-1', name: 'Widget', stock: 42 }],
    ['SKU-2', { sku: 'SKU-2', name: 'Gadget', stock: 7 }],
  ]);

  @Get()
  @RequireClaim('inventory.products.list', 'View products')
  list() {
    return [...this.products.values()];
  }

  @Post()
  @RequireClaim('inventory.products.create', 'Create product')
  create(@Body() body: { sku: string; name: string; stock?: number }) {
    this.products.set(body.sku, { sku: body.sku, name: body.name, stock: body.stock ?? 0 });
    return { sku: body.sku, created: true };
  }

  @Delete(':sku')
  @RequireClaim('inventory.products.delete', 'Delete product')
  remove(@Param('sku') sku: string, @Req() req: IamRequest) {
    // IamGuard attached the token context — provenance for audit logs.
    void req.iam?.sub;
    const existed = this.products.delete(sku);
    return { sku, deleted: existed };
  }
}
