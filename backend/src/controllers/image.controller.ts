import type { Request, Response } from 'express';
import * as imageService from '../services/image.service.js';
import { paramsOf } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';

/** GET /api/products/:id/image -> the photo bytes, cached for a year (the URL changes with the photo) */
export async function get(req: Request, res: Response) {
  const image = await imageService.get(paramsOf(req, IdParams).id);
  res.set({
    'Content-Type': image.content_type,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'", // an image, never a page
  });
  res.send(image.data);
}

/** POST /api/admin/products/:id/image (multipart form, field "image") -> 201 { image_url } */
export async function upload(req: Request, res: Response) {
  res.status(201).json(await imageService.upload(paramsOf(req, IdParams).id, req.file?.buffer));
}

/** DELETE /api/admin/products/:id/image -> back to the built-in photo */
export async function remove(req: Request, res: Response) {
  res.json(await imageService.remove(paramsOf(req, IdParams).id));
}
