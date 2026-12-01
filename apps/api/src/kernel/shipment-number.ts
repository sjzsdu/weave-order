export function shipmentNo(shipmentId: string): string {
  return `SH-${shipmentId.slice(0, 8).toUpperCase()}`;
}
