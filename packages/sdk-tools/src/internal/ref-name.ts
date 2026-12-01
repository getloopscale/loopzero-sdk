/**
 * Whether a branch, tag or commit name taken from the model is usable in a request: 1 to 255
 * characters, no control character, no whitespace, no `..`, and none of `~ ^ : ? * [ \`, which
 * git refuses in a ref name. The value is still percent-encoded where it is sent.
 */
export function isUsableRefName(ref: string): boolean {
  return (
    ref.length > 0 &&
    ref.length <= 255 &&
    !/\p{Cc}/u.test(ref) &&
    !ref.includes("..") &&
    !/[\s~^:?*[\\]/.test(ref)
  );
}
