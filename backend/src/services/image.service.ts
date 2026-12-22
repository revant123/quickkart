import { HttpError } from '../utils/httpError.js';
import { bumpCatalogVersion } from '../cache/redisCache.js';
import { sniffImageType } from '../utils/imageType.js';
import * as catalogRepository from '../repositories/catalog.repository.js';
import * as imageRepository from '../repositories/image.repository.js';
import * as storeRepository from '../repositories/store.repository.js';

// ---------------------------------------------------------------------------
// Product photos. Staff upload a JPEG/PNG/WebP (max 1 MB); it's stored in
// PostgreSQL and served with long-lived cache headers. The URL carries a
// version (?v=...), so a new upload gets a new URL and browsers never show a
// stale photo, while unchanged photos are cached for a year.
// ---------------------------------------------------------------------------

/** A product's picture shows in every store, so every store's cached pages change. */
async function bumpAllStores() {
  const ids = await storeRepository.listAllIds();
  await Promise.all(ids.map((id) => bumpCatalogVersion(id)));
}

export async function get(productId: number) {
  const image = await imageRepository.find(productId);
  if (!image) throw new HttpError(404, 'image_not_found');
  return image;
}

/** 400 image_required | 415 unsupported_image_type | 404 product_not_found */
export async function upload(productId: number, file: Buffer | undefined) {
  if (!file) throw new HttpError(400, 'image_required');
  const type = sniffImageType(file);
  if (!type) throw new HttpError(415, 'unsupported_image_type');
  if (!(await catalogRepository.productExists(productId))) throw new HttpError(404, 'product_not_found');

  await imageRepository.upsert(productId, type, file);
  const imageUrl = `/api/products/${productId}/image?v=${Date.now()}`;
  await imageRepository.setProductImageUrl(productId, imageUrl);
  await bumpAllStores();
  return { image_url: imageUrl };
}

/** Back to the built-in photo (or no picture). */
export async function remove(productId: number) {
  await imageRepository.remove(productId);
  const row = await imageRepository.resetProductImageUrl(productId);
  if (!row) throw new HttpError(404, 'product_not_found');
  await bumpAllStores();
  return { image_url: row.image_url };
}
