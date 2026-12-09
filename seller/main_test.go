package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

var fixedNow = func() time.Time { return time.Date(2026, 1, 15, 12, 0, 0, 0, time.UTC) }

func get(t *testing.T, h http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func TestSnapshotShape(t *testing.T) {
	mux := newMux(func() (int64, error) { return 321, nil }, fixedNow)
	rec := get(t, mux, "/v1/snapshot")
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if note, _ := got["note"].(string); got["block_height"] != float64(321) || got["btc_usd"] == nil || note == "" {
		t.Fatalf("unexpected snapshot: %v", got)
	}
}

func TestSnapshotBitcoindDown(t *testing.T) {
	mux := newMux(func() (int64, error) { return 0, errors.New("down") }, fixedNow)
	if rec := get(t, mux, "/v1/snapshot"); rec.Code != http.StatusBadGateway {
		t.Fatalf("status %d", rec.Code)
	}
}

func TestReportIsLargerThanSnapshot(t *testing.T) {
	mux := newMux(func() (int64, error) { return 7, nil }, fixedNow)
	rep := get(t, mux, "/v1/report")
	snap := get(t, mux, "/v1/snapshot")
	if rep.Code != http.StatusOK {
		t.Fatalf("status %d", rep.Code)
	}
	var got struct {
		Series []map[string]any `json:"series"`
	}
	if err := json.Unmarshal(rep.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Series) != 30 {
		t.Fatalf("series len %d", len(got.Series))
	}
	if rep.Body.Len() <= 5*snap.Body.Len() {
		t.Fatalf("report (%d bytes) not meaningfully larger than snapshot (%d)", rep.Body.Len(), snap.Body.Len())
	}
}

func TestHealthz(t *testing.T) {
	mux := newMux(func() (int64, error) { return 0, errors.New("unused") }, fixedNow)
	if rec := get(t, mux, "/healthz"); rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
}

func TestBitcoindHeightRPC(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, p, ok := r.BasicAuth(); !ok || u != "u" || p != "p" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"result":1234,"error":null,"id":"seller"}`))
	}))
	defer srv.Close()
	h, err := bitcoindHeight(srv.Client(), srv.URL, "u", "p")()
	if err != nil || h != 1234 {
		t.Fatalf("height %d err %v", h, err)
	}
}

func TestBitcoindHeightRPCError(t *testing.T) {
	for name, body := range map[string]string{
		"rpc error":    `{"result":null,"error":{"code":-28,"message":"loading"},"id":"seller"}`,
		"empty result": `{"result":null,"error":null,"id":"seller"}`,
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(body))
		}))
		if _, err := bitcoindHeight(srv.Client(), srv.URL, "u", "p")(); err == nil {
			t.Errorf("%s: expected an error", name)
		}
		srv.Close()
	}
}
