package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"time"

	librespot "github.com/devgianlu/go-librespot"
	"github.com/devgianlu/go-librespot/ap"
	"github.com/devgianlu/go-librespot/apresolve"
	"github.com/devgianlu/go-librespot/dealer"
	"github.com/devgianlu/go-librespot/login5"
	pb "github.com/devgianlu/go-librespot/proto/spotify"
	connect "github.com/devgianlu/go-librespot/proto/spotify/connectstate"
	"github.com/devgianlu/go-librespot/proto/spotify/connectstate/devices"
	credentials "github.com/devgianlu/go-librespot/proto/spotify/login5/v3/credentials"
	"github.com/devgianlu/go-librespot/spclient"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/spotify"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

// An event stream error invalidates the entire observation, even if the
// library would automatically reconnect a moment later.
type streamLog struct {
	librespot.NullLogger
	cancel context.CancelFunc
}

func (l *streamLog) WithError(error) librespot.Logger       { return l }
func (l *streamLog) WithField(string, any) librespot.Logger { return l }
func (l *streamLog) Errorf(string, ...any)                  { l.cancel() }
func (l *streamLog) Error(...any)                           { l.cancel() }

type account struct {
	ID       string
	Username string
	Data     []byte
}

func pair(ctx context.Context, client *http.Client, point *ap.Accesspoint, id, path string) error {
	endpoint := spotify.Endpoint
	endpoint.DeviceAuthURL = "https://accounts.spotify.com/oauth2/device/authorize"
	config := oauth2.Config{ClientID: librespot.ClientIdHex, Endpoint: endpoint, Scopes: []string{"streaming", "user-read-playback-state"}}
	ctx = context.WithValue(ctx, oauth2.HTTPClient, client)
	code, err := config.DeviceAuth(ctx)
	if err != nil {
		return errors.New("Spotify device authorization request failed")
	}
	fmt.Fprintf(os.Stderr, "Authorize at %s with code %s before %s\n", code.VerificationURI, code.UserCode, code.Expiry.Local().Format("15:04:05"))
	token, err := config.DeviceAccessToken(ctx, code)
	if err != nil {
		return errors.New("device authorization expired, declined or failed")
	}
	username, _ := token.Extra("username").(string)
	if err = point.ConnectSpotifyToken(ctx, username, token.AccessToken); err != nil {
		return errors.New("Spotify access point login failed")
	}
	data, err := json.Marshal(account{id, point.Username(), point.StoredCredentials()})
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".connect-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

type route struct {
	DeviceID string          `json:"device_id"`
	Output   json.RawMessage `json:"output"`
}

func identify(c *connect.Cluster) *route {
	id := c.GetActiveDeviceId()
	out := c.GetDevice()[id].GetAudioOutputDeviceInfo()
	if id == "" || out == nil || strings.TrimSpace(out.GetDeviceName()) == "" {
		return nil
	}
	switch out.GetAudioOutputDeviceType() {
	case connect.AudioOutputDeviceType_UNKNOWN_AUDIO_OUTPUT_DEVICE_TYPE:
		// Realtek on Windows supplies a name and category but no type.
		if out.GetCategory() != connect.AudioOutputCategory_AUDIO_OUTPUT_CATEGORY_HEADPHONES &&
			out.GetCategory() != connect.AudioOutputCategory_AUDIO_OUTPUT_CATEGORY_SPEAKER {
			return nil
		}
	case connect.AudioOutputDeviceType_BUILT_IN_SPEAKER, connect.AudioOutputDeviceType_BLUETOOTH,
		connect.AudioOutputDeviceType_LINE_OUT, connect.AudioOutputDeviceType_AIRPLAY,
		connect.AudioOutputDeviceType_AUTOMOTIVE, connect.AudioOutputDeviceType_CAR_PROJECTED:
	default:
		return nil
	}
	data, err := protojson.Marshal(out)
	if err != nil {
		return nil
	}
	return &route{id, data}
}

const updates = "hm://connect-state/v1/cluster"

var pairingRequired = errors.New("Connect login missing or rejected. Run azan.py pair")

func observe(ctx context.Context, path, mode string) error {
	pairing := mode == "pair"
	var a account
	if pairing {
		var raw [20]byte
		rand.Read(raw[:])
		a.ID = hex.EncodeToString(raw[:])
	} else {
		data, err := os.ReadFile(path)
		if err != nil || json.Unmarshal(data, &a) != nil || len(a.ID) != 40 || a.Username == "" || len(a.Data) == 0 {
			return pairingRequired
		}
	}
	id := a.ID
	client := &http.Client{Timeout: 30 * time.Second}
	log := &librespot.NullLogger{}
	ct, err := retrieveClientToken(ctx, client, id)
	if err != nil {
		return fmt.Errorf("client registration: %w", err)
	}
	resolver := apresolve.NewApResolver(log, client, true)
	addr, err := resolver.GetAccesspoint(ctx)
	if err != nil {
		return errors.New("access point resolution failed")
	}
	point := ap.NewAccesspoint(log, addr, id)
	defer point.Close()
	if pairing {
		return pair(ctx, client, point, id, path)
	}
	if err = point.ConnectStored(ctx, a.Username, a.Data); err != nil {
		var rejected *ap.AccesspointLoginError
		if errors.As(err, &rejected) {
			switch rejected.Message.GetErrorCode() {
			case pb.ErrorCode_BadCredentials, pb.ErrorCode_CouldNotValidateCredentials:
				return pairingRequired
			}
		}
		return errors.New("Connect login failed, check connectivity")
	}
	if mode == "check" {
		return nil
	}
	login := login5.NewLogin5(log, client, id, ct)
	if err = login.Login(ctx, &credentials.StoredCredential{Username: point.Username(), Data: point.StoredCredentials()}); err != nil {
		return errors.New("Spotify login5 failed")
	}
	spAddr, err := resolver.GetSpclient(ctx)
	if err != nil {
		return errors.New("Connect service resolution failed")
	}
	sp, err := spclient.NewSpclient(ctx, log, client, spAddr, login.AccessToken(), id, ct)
	if err != nil {
		return errors.New("Connect client initialization failed")
	}
	dealerAddr, err := resolver.GetDealer(ctx)
	if err != nil {
		return errors.New("event stream resolution failed")
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stream := dealer.NewDealer(&streamLog{cancel: cancel}, client, dealerAddr, login.AccessToken())
	defer stream.Close()
	if err := stream.Connect(ctx); err != nil {
		return errors.New("could not connect to Spotify's event stream")
	}
	const hello = "hm://pusher/v1/connections/"

	messages := stream.ReceiveMessage(hello, updates)
	// One process per pause. Once continuity is lost, never establish a
	// replacement baseline during this prayer.
	var conn string
	snapshot := func() (*connect.Cluster, error) {
		return sp.PutConnectState(ctx, conn, &connect.PutStateRequest{
			MemberType: connect.MemberType_CONNECT_STATE, PutStateReason: connect.PutStateReason_NEW_DEVICE,
			Device: &connect.Device{DeviceInfo: &connect.DeviceInfo{
				DeviceId: id, Name: "Spotify Azan", DeviceType: devices.DeviceType_OBSERVER,
				Capabilities: &connect.Capabilities{Hidden: true, NeedsFullPlayerState: true},
			}},
		})
	}
	var initial *connect.Cluster
	select {
	case <-ctx.Done():
		return ctx.Err()
	case msg := <-messages:
		conn = msg.Headers["Spotify-Connection-Id"]
		if !strings.HasPrefix(msg.Uri, hello) || conn == "" {
			return errors.New("missing Connect handshake")
		}
	}
	initial, err = snapshot()
	if err != nil {
		return errors.New("Connect snapshot failed")
	}
	output := identify(initial)
	if err = json.NewEncoder(os.Stdout).Encode(output); err != nil || output == nil {
		return err
	}
	if !initial.GetPlayerState().GetIsPlaying() || initial.GetPlayerState().GetIsPaused() {
		return nil
	}
	requests := make(chan struct{})
	go func() {
		defer close(requests)
		scanner := bufio.NewScanner(os.Stdin)
		for scanner.Scan() {
			select {
			case requests <- struct{}{}:
			case <-ctx.Done():
				return
			}
		}
	}()
	return monitor(ctx, initial, messages, requests, snapshot, os.Stdout)
}

func monitor(ctx context.Context, initial *connect.Cluster, messages <-chan dealer.Message, requests <-chan struct{}, snapshot func() (*connect.Cluster, error), w io.Writer) error {
	paused := false
	verified := make(chan bool, 1)
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case msg, ok := <-messages:
			if !ok || !strings.HasPrefix(msg.Uri, updates) {
				return errors.New("Connect stream interrupted")
			}
			var event connect.ClusterUpdate
			if proto.Unmarshal(msg.Payload, &event) != nil || !unchanged(initial, event.Cluster) {
				return errors.New("output changed or unavailable")
			}
			if event.Cluster.GetPlayerState().GetIsPaused() {
				paused = true
			}
		case _, ok := <-requests:
			if !ok {
				return nil
			}
			// Keep consuming route changes while the HTTP snapshot is in flight.
			go func() {
				current, err := snapshot()
				verified <- err == nil && unchanged(initial, current) && current.GetPlayerState().GetIsPaused()
			}()
		case valid := <-verified:
			if !valid || ctx.Err() != nil || !paused {
				return errors.New("cannot confirm paused output")
			}
			if err := json.NewEncoder(w).Encode(identify(initial)); err != nil {
				return err
			}
		}
	}
}

func unchanged(a, b *connect.Cluster) bool {
	id := a.GetActiveDeviceId()
	return id != "" && id == b.GetActiveDeviceId() && b.GetDevice()[id].GetAudioOutputDeviceInfo() != nil &&
		proto.Equal(a.GetDevice()[id].GetAudioOutputDeviceInfo(), b.GetDevice()[id].GetAudioOutputDeviceInfo())
}

func main() {
	if len(os.Args) != 3 || (os.Args[1] != "pair" && os.Args[1] != "watch" && os.Args[1] != "check") {
		fmt.Fprintln(os.Stderr, "usage: azan-connect pair|watch|check FILE")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	if err := observe(ctx, os.Args[2], os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if errors.Is(err, pairingRequired) {
			os.Exit(3)
		}
		os.Exit(1)
	}
}
