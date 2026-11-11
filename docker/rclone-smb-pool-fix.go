// Build-time correction for rclone v1.76.0. Go evaluates deferred arguments
// immediately; these returns must pass the final operation error to the pool.
// Keep the source match strict so an upstream upgrade cannot silently misapply.
package main

import (
 "fmt"
 "os"
 "strings"
)

func main() {
 file := os.Args[len(os.Args)-1]
 raw, err := os.ReadFile(file)
 if err != nil { panic(err) }
 source := string(raw)
 for _, receiver := range []string{"f", "o.fs"} {
  from := "defer " + receiver + ".putConnection(&cn, err)"
  expected := 2
  if receiver == "o.fs" { expected = 1 }
  if count := strings.Count(source, from); count != expected {
   panic(fmt.Sprintf("rclone SMB source changed: %s matches %d, expected %d", receiver, count, expected))
  }
  source = strings.ReplaceAll(source, from, "defer func() { " + receiver + ".putConnection(&cn, err) }()")
 }
 if err := os.WriteFile(file, []byte(source), 0644); err != nil { panic(err) }
}
