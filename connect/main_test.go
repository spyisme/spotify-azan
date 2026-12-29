package main

import (
	"bytes"
	"context"
	"github.com/devgianlu/go-librespot/dealer"
	connect "github.com/devgianlu/go-librespot/proto/spotify/connectstate"
	"google.golang.org/protobuf/proto"
	"testing"
	"time"
)

func TestIdentity(t *testing.T) {
	d := &connect.DeviceInfo{}
	c := &connect.Cluster{ActiveDeviceId: "phone", Device: map[string]*connect.DeviceInfo{"phone": d}}
	for _, bad := range []*connect.AudioOutputDeviceInfo{nil, {}, {DeviceName: proto.String("unknown")}, {AudioOutputDeviceType: connect.AudioOutputDeviceType_BLUETOOTH.Enum()}} {
		d.AudioOutputDeviceInfo = bad
		if identify(c) != nil {
			t.Fatal("accepted incomplete output")
		}
	}
	d.AudioOutputDeviceInfo = &connect.AudioOutputDeviceInfo{DeviceName: proto.String("SPY"), AudioOutputDeviceType: connect.AudioOutputDeviceType_BLUETOOTH.Enum()}
	if got := identify(c); got == nil || got.DeviceID != "phone" {
		t.Fatal(got)
	}
	original := proto.Clone(c).(*connect.Cluster)
	c.PlayerState = &connect.PlayerState{IsPaused: true}
	if !unchanged(original, c) {
		t.Fatal("pause changed route")
	}
	d.AudioOutputDeviceInfo.DeviceName = proto.String("other")
	if unchanged(original, c) {
		t.Fatal("missed switch")
	}
	d.AudioOutputDeviceInfo = &connect.AudioOutputDeviceInfo{DeviceName: proto.String("Headphones (Realtek(R) Audio)"), Category: connect.AudioOutputCategory_AUDIO_OUTPUT_CATEGORY_HEADPHONES.Enum()}
	if identify(c) == nil || unchanged(original, c) {
		t.Fatal("wired category")
	}
	c.ActiveDeviceId = "other"
	if identify(c) != nil || unchanged(original, c) || unchanged(original, nil) {
		t.Fatal("missing player")
	}
}

func TestMonitor(t *testing.T) {
	initial := &connect.Cluster{ActiveDeviceId: "phone", Device: map[string]*connect.DeviceInfo{
		"phone": {AudioOutputDeviceInfo: &connect.AudioOutputDeviceInfo{
			DeviceName: proto.String("SPY"), AudioOutputDeviceType: connect.AudioOutputDeviceType_BLUETOOTH.Enum(),
		}},
	}}
	paused := proto.Clone(initial).(*connect.Cluster)
	paused.PlayerState = &connect.PlayerState{IsPaused: true}
	disconnected := proto.Clone(paused).(*connect.Cluster)
	disconnected.Device["phone"].AudioOutputDeviceInfo.AudioOutputDeviceType = connect.AudioOutputDeviceType_BUILT_IN_SPEAKER.Enum()
	for _, tc := range []struct {
		name         string
		event, final *connect.Cluster
		allow        bool
	}{
		{"same", paused, paused, true},
		{"reconnected", disconnected, paused, false},
		{"missed disconnect", paused, disconnected, false},
		{"missing pause", initial, paused, false},
		{"missing snapshot", paused, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			events := make(chan dealer.Message)
			requests := make(chan struct{})
			payload, err := proto.Marshal(&connect.ClusterUpdate{Cluster: tc.event})
			if err != nil {
				t.Fatal(err)
			}
			go func() {
				select {
				case events <- dealer.Message{Uri: updates, Payload: payload}:
				case <-ctx.Done():
					return
				}
				select {
				case requests <- struct{}{}:
				case <-ctx.Done():
				}
			}()
			var response bytes.Buffer
			monitor(ctx, initial, events, requests, func() (*connect.Cluster, error) { return tc.final, nil }, &response)
			if (response.Len() > 0) != tc.allow {
				t.Fatalf("unexpected response %s", response.String())
			}
		})
	}
}
