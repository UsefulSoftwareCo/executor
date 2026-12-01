import { dlopen, FFIType } from "bun:ffi";

const libc = dlopen("libc.so.6", {
  syscall: { args: [FFIType.i64, FFIType.u64, FFIType.u64, FFIType.u32], returns: FFIType.i64 },
});
console.log(String(libc.symbols.syscall(444, 0, 0, 1)));
