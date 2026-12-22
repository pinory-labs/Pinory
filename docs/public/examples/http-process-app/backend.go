// A precompiled native alternative. HTTP and Host API contracts are identical to Python.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

var hostClient = &http.Client{Timeout: 15 * time.Second}

func callHost(method string, value any, context string) error {
	body, err := json.Marshal(value)
	if err != nil {
		return err
	}
	request, err := http.NewRequest("POST", os.Getenv("PINORY_HOST_URL")+"/v1/call/"+method, bytes.NewReader(body))
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+os.Getenv("PINORY_HOST_TOKEN"))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-Pinory-Context", context)
	response, err := hostClient.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != 200 {
		return fmt.Errorf("Host API HTTP %d", response.StatusCode)
	}
	return nil
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("/calculate", func(w http.ResponseWriter, r *http.Request) {
		var value struct {
			Quantity       int64 `json:"quantity"`
			UnitPriceCents int64 `json:"unitPriceCents"`
		}
		w.Header().Set("Content-Type", "application/json")
		if r.Method != "POST" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1048576)).Decode(&value) != nil {
			http.Error(w, "Invalid input", 400)
			return
		}
		json.NewEncoder(w).Encode(map[string]int64{"totalCents": value.Quantity * value.UnitPriceCents})
	})
	mux.HandleFunc("/state", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]int{"pid": os.Getpid()})
	})
	mux.HandleFunc("/background/register", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" {
			http.Error(w, "Method not allowed", 405)
			return
		}
		err := callHost("background.schedule", map[string]any{"serviceId": "refresh", "planId": "sample", "dueAt": time.Now().UnixMilli(), "payload": map[string]any{}}, r.Header.Get("X-Pinory-Context"))
		if err != nil {
			http.Error(w, "Registration failed", 502)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, "{}")
	})
	mux.HandleFunc("/background/run", func(w http.ResponseWriter, r *http.Request) {
		var value struct {
			ExecutionID string `json:"executionId"`
		}
		if r.Method != "POST" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1048576)).Decode(&value) != nil {
			http.Error(w, "Invalid input", 400)
			return
		}
		body, _ := json.Marshal(map[string]any{"executionId": value.ExecutionID, "updatedAt": time.Now().UnixMilli()})
		var dataDirectories map[string]string
		if err := json.Unmarshal([]byte(os.Getenv("PINORY_DATA_DIRS")), &dataDirectories); err != nil || dataDirectories["default"] == "" {
			http.Error(w, "Data unavailable", 500)
			return
		}
		data := dataDirectories["default"]
		if err := os.MkdirAll(data, 0700); err != nil {
			http.Error(w, "Data unavailable", 500)
			return
		}
		temp, err := os.CreateTemp(data, ".latest-run-*")
		if err != nil {
			http.Error(w, "Save failed", 500)
			return
		}
		tempName := temp.Name()
		_, writeErr := temp.Write(body)
		closeErr := temp.Close()
		if writeErr != nil || closeErr != nil ||
			os.Rename(tempName, filepath.Join(data, "latest-run.json")) != nil {
			_ = os.Remove(tempName)
			http.Error(w, "Save failed", 500)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]int64{"nextRunAt": time.Now().UnixMilli() + 300000})
	})
	mux.HandleFunc("/host", func(w http.ResponseWriter, r *http.Request) {
		request, _ := http.NewRequest("GET", os.Getenv("PINORY_HOST_URL")+"/v1/context", nil)
		request.Header.Set("Authorization", "Bearer "+os.Getenv("PINORY_HOST_TOKEN"))
		request.Header.Set("X-Pinory-Context", r.Header.Get("X-Pinory-Context"))
		response, err := hostClient.Do(request)
		if err != nil {
			http.Error(w, "Host unavailable", 502)
			return
		}
		defer response.Body.Close()
		var value any
		json.NewDecoder(response.Body).Decode(&value)
		json.NewEncoder(w).Encode(value)
	})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Printf("PINORY_READY {\"port\":%d}\n", listener.Addr().(*net.TCPAddr).Port)
	if err := http.Serve(listener, mux); err != nil {
		panic(err)
	}
}
