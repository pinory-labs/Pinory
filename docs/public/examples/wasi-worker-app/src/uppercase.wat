(module
  (import "wasi_snapshot_preview1" "fd_read"
    (func $read (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_write"
    (func $write (param i32 i32 i32 i32) (result i32)))
  (memory (export "memory") 1)
  (func (export "_initialize"))
  ;; WASI iovec at 0, result count at 8, and a reusable buffer at 16.
  (func (export "uppercase") (result i32)
    (local $count i32) (local $offset i32) (local $byte i32) (local $errno i32)
    (i32.store (i32.const 0) (i32.const 16))
    (loop $chunks
      (i32.store (i32.const 4) (i32.const 4096))
      (local.set $errno (call $read (i32.const 0) (i32.const 0) (i32.const 1) (i32.const 8)))
      (if (local.get $errno) (then (return (local.get $errno))))
      (local.set $count (i32.load (i32.const 8)))
      (if (i32.eqz (local.get $count)) (then (return (i32.const 0))))
      (local.set $offset (i32.const 0))
      (loop $bytes
        (local.set $byte (i32.load8_u offset=16 (local.get $offset)))
        (if (i32.le_u (i32.sub (local.get $byte) (i32.const 97)) (i32.const 25))
          (then (i32.store8 offset=16 (local.get $offset) (i32.sub (local.get $byte) (i32.const 32)))))
        (local.set $offset (i32.add (local.get $offset) (i32.const 1)))
        (br_if $bytes (i32.lt_u (local.get $offset) (local.get $count))))
      (i32.store (i32.const 4) (local.get $count))
      (local.set $errno (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 8)))
      (if (local.get $errno) (then (return (local.get $errno))))
      (if (i32.ne (i32.load (i32.const 8)) (local.get $count)) (then (return (i32.const -1))))
      (br $chunks))
    (unreachable))
)
