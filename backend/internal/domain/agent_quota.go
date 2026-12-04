package domain

// AgentQuota is the plan and usage meters a harness without AO-managed accounts
// reports for the login it is signed in with on this computer.
type AgentQuota struct {
	Agent  AgentHarness
	Plan   string
	Limits AgentAccountLimits
}
