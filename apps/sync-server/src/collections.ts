// The collection list lives in the protocol package, shared with the hosted
// backend, so the two servers can never accept different collections.
export { COLLECTIONS, isCollection, type Collection } from '@zykeco/sync-protocol';
