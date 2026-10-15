package main

import (
 "encoding/json"
 "fmt"
 "os"
)

func main() {
 if len(os.Args) != 2 { panic("expected JSON argument") }
 var value struct { Quantity int64 `json:"quantity"`; Price int64 `json:"unitPriceCents"` }
 if err := json.Unmarshal([]byte(os.Args[1]), &value); err != nil { panic(err) }
 if value.Quantity < 0 || value.Quantity > 1000000 || value.Price < 0 || value.Price > 1000000 { panic("values out of range") }
 fmt.Printf("{\"totalCents\":%d,\"backend\":\"native\"}\n", value.Quantity * value.Price)
}
