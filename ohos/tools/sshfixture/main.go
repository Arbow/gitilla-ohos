// Disposable loopback SSH fixture. Accept a single generated key and serve
// only the supplied test repository, never the path from a client command.
package main

import (
	"bytes"
	"fmt"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"os"
	"os/exec"
)

func main() {
	key, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	signer, err := ssh.ParsePrivateKey(key)
	if err != nil {
		panic(err)
	}
	pub, err := os.ReadFile(os.Args[2])
	if err != nil {
		panic(err)
	}
	user, _, _, _, err := ssh.ParseAuthorizedKey(pub)
	if err != nil {
		panic(err)
	}
	config := &ssh.ServerConfig{PublicKeyCallback: func(m ssh.ConnMetadata, k ssh.PublicKey) (*ssh.Permissions, error) {
		if m.User() == "git" && bytes.Equal(k.Marshal(), user.Marshal()) {
			return nil, nil
		}
		return nil, fmt.Errorf("denied")
	}}
	config.AddHostKey(signer)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		panic(err)
	}
	fmt.Println(listener.Addr(), ssh.FingerprintSHA256(signer.PublicKey()))
	for {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			_, channels, requests, err := ssh.NewServerConn(conn, config)
			if err != nil {
				return
			}
			go ssh.DiscardRequests(requests)
			for c := range channels {
				ch, rq, err := c.Accept()
				if err != nil {
					return
				}
				for r := range rq {
					var arg struct{ Cmd string }
					if r.Type != "exec" || ssh.Unmarshal(r.Payload, &arg) != nil || arg.Cmd != "git-upload-pack '/test.git'" && arg.Cmd != "git-upload-pack '/leaf.git'" && arg.Cmd != "git-receive-pack '/test.git'" {
						r.Reply(false, nil)
						continue
					}
					r.Reply(true, nil)
					repo := os.Args[3]
					if arg.Cmd == "git-upload-pack '/leaf.git'" {
						repo = os.Args[4]
					}
					operation := "upload-pack"
					if arg.Cmd == "git-receive-pack '/test.git'" {
						operation = "receive-pack"
					}
					cmd := exec.Command("git", operation, repo)
					cmd.Stdout = ch
					cmd.Stderr = ch.Stderr()
					pipe, _ := cmd.StdinPipe()
					go func() { defer pipe.Close(); io.Copy(pipe, ch) }()
					err = cmd.Run()
					ch.CloseWrite()
					if err == nil {
						ch.SendRequest("exit-status", false, []byte{0, 0, 0, 0})
					}
					ch.Close()
					// Allow the peer to drain Git's final packet and close
					// its side of the channel before closing the TCP stream.
					for range rq {
					}
					return
				}
			}
		}()
	}
}
