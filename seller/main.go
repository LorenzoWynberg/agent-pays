// Command seller is the paid API behind Aperture. It does no payment logic
// itself: Aperture sits in front and only forwards requests that carry a paid
// L402 token. Standard library only.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"
)

// blockSource returns the current regtest block height.
type blockSource func() (int64, error)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// bitcoindHeight returns a blockSource that calls getblockcount over JSON-RPC.
func bitcoindHeight(client *http.Client, url, user, pass string) blockSource {
	return func() (int64, error) {
		body := []byte(`{"jsonrpc":"1.0","id":"seller","method":"getblockcount","params":[]}`)
		req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
		if err != nil {
			return 0, err
		}
		req.SetBasicAuth(user, pass)
		req.Header.Set("Content-Type", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			return 0, err
		}
		defer resp.Body.Close()
		var out struct {
			Result *int64 `json:"result"`
			Error  *struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
			return 0, err
		}
		if out.Error != nil {
			return 0, fmt.Errorf("bitcoind: %s", out.Error.Message)
		}
		if out.Result == nil {
			return 0, errors.New("bitcoind: empty result")
		}
		return *out.Result, nil
	}
}

func newMux(height blockSource, now func() time.Time) *http.ServeMux {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	mux.HandleFunc("GET /v1/snapshot", func(w http.ResponseWriter, r *http.Request) {
		h, err := height()
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"btc_usd":      64250.0,
			"block_height": h,
			"network":      "regtest",
			"as_of":        now().UTC().Format(time.RFC3339),
			"note":         "Static price, live regtest height. Paid for with a Lightning L402 token.",
		})
	})

	mux.HandleFunc("GET /v1/report", func(w http.ResponseWriter, r *http.Request) {
		h, err := height()
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, buildReport(h, now()))
	})

	return mux
}

type reportRow struct {
	Day    string  `json:"day"`
	Open   float64 `json:"open"`
	High   float64 `json:"high"`
	Low    float64 `json:"low"`
	Close  float64 `json:"close"`
	Volume float64 `json:"volume_btc"`
}

// buildReport returns a deterministic, larger payload than the snapshot.
func buildReport(height int64, now time.Time) map[string]any {
	const days = 30
	rows := make([]reportRow, 0, days)
	price := 62000.0
	for i := 0; i < days; i++ {
		d := now.UTC().AddDate(0, 0, i-days+1)
		step := float64((i*37)%11-5) * 85
		open := price
		price += step
		rows = append(rows, reportRow{
			Day:    d.Format("2006-01-02"),
			Open:   open,
			High:   max(open, price) + 120,
			Low:    min(open, price) - 120,
			Close:  price,
			Volume: 900 + float64((i*53)%400),
		})
	}
	return map[string]any{
		"title":        "30-day BTC/USD report",
		"network":      "regtest",
		"block_height": height,
		"series":       rows,
		"note":         "Synthetic data for the L402 demo.",
	}
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func main() {
	height := bitcoindHeight(
		&http.Client{Timeout: 5 * time.Second},
		env("BITCOIND_RPC_URL", "http://bitcoind:18443"),
		env("BITCOIND_RPC_USER", "regtest"),
		env("BITCOIND_RPC_PASS", "regtest"),
	)
	addr := env("SELLER_ADDR", ":8090")
	log.Printf("seller listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, newMux(height, time.Now)))
}
