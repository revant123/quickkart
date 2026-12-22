// Business rules shared by several layers (validation and services).

/** The most units of one product per cart line or checkout line. */
export const MAX_QTY = 20;

/** Customers see a stock count only when it's this low or lower. */
export const LOW_STOCK = 5;

/** How many saved delivery addresses one customer may keep. */
export const MAX_ADDRESSES = 10;
