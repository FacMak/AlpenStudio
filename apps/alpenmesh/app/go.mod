module alpenmesh/studio

go 1.24

require (
	go.bug.st/serial v1.6.2
	github.com/creack/goselect v0.1.2
	golang.org/x/sys v0.25.0
)

replace (
	go.bug.st/serial => ./third_party/go-serial
	github.com/creack/goselect => ./third_party/goselect
	golang.org/x/sys => ./third_party/sys
)
