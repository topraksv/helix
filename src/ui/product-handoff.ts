/**
 * A product defined on the way to an operation reaches the form that asked by hand, and the way home is a plain back
 * step. In the address it rode a back step that also rewrote where it landed: when the browser lands that step late
 * (expo-router gives `history.go` 100 ms) the router reads the old address back as the user's own Back and rebuilds
 * the form, without the product, or asks a form already touched about leaving.
 */
let receive: ((productId: string) => void) | null = null;

/** The operation form, for as long as it is mounted. Returns the undo. */
export function awaitProduct(receiver: (productId: string) => void): () => void {
  receive = receiver;
  return () => {
    if (receive === receiver) receive = null;
  };
}

/** False when no form waits: the product screen was opened by its address and has no form to go back to. */
export function handProduct(productId: string): boolean {
  receive?.(productId);
  return receive != null;
}
