// A precompiled native alternative. HTTP and Host API contracts are identical to Python.
package main

import (
    "encoding/json"
    "fmt"
    "net"
    "net/http"
    "os"
)

func main() {
    mux := http.NewServeMux()
    mux.HandleFunc("/calculate", func(w http.ResponseWriter, r *http.Request) {
        var value struct { Quantity int64 `json:"quantity"`; UnitPriceCents int64 `json:"unitPriceCents"` }
        w.Header().Set("Content-Type", "application/json")
        if r.Method != "POST" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1048576)).Decode(&value) != nil { http.Error(w, "Invalid input", 400); return }
        json.NewEncoder(w).Encode(map[string]int64{"totalCents": value.Quantity * value.UnitPriceCents})
    })
    mux.HandleFunc("/state", func(w http.ResponseWriter, r *http.Request) { json.NewEncoder(w).Encode(map[string]int{"pid": os.Getpid()}) })
    mux.HandleFunc("/host", func(w http.ResponseWriter, r *http.Request) {
        request, _ := http.NewRequest("GET", os.Getenv("PINORY_HOST_URL") + "/v1/context", nil)
        request.Header.Set("Authorization", "Bearer " + os.Getenv("PINORY_HOST_TOKEN"))
        request.Header.Set("X-Pinory-Context", r.Header.Get("X-Pinory-Context"))
        response, err := http.DefaultClient.Do(request)
        if err != nil { http.Error(w, "Host unavailable", 502); return }; defer response.Body.Close()
        var value any; json.NewDecoder(response.Body).Decode(&value); json.NewEncoder(w).Encode(value)
    })
    listener, err := net.Listen("tcp", "127.0.0.1:0")
    if err != nil { panic(err) }
    fmt.Printf("PINORY_READY {\"port\":%d}\n", listener.Addr().(*net.TCPAddr).Port)
    if err := http.Serve(listener, mux); err != nil { panic(err) }
}
