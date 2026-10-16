"""Agents with "swarm": false are served but never dispatched by any mode.

Used for dedicated backends (e.g. the OpenHands agent) that an external tool
talks to directly: the proxy still spawns their llama-server, but the
coordinator must not route swarm prompts to them.
"""
import pytest

SERVER_ONLY = [{'name': 'openhands', 'port': 18084, 'swarm': False}]
PARAM = [{'_extra_agents': SERVER_ONLY}]
SWARM = ['architect', 'foreman', 'programmer', 'reviewer']


@pytest.mark.parametrize('matrix', PARAM, indirect=True)
def test_flat_without_roster_skips_server_only_agent(matrix):
    matrix.set_mode('flat')
    env = matrix.dispatch('hello')
    assert sorted(env['agents'].keys()) == SWARM
    assert matrix.mocks['openhands'].prompts_received == []


@pytest.mark.parametrize('matrix', PARAM, indirect=True)
def test_explicit_roster_cannot_include_server_only_agent(matrix):
    matrix.set_mode('flat')
    matrix.set_roster('flat', ['architect', 'openhands'])
    env = matrix.dispatch('hello')
    assert sorted(env['agents'].keys()) == ['architect']
    assert matrix.mocks['openhands'].prompts_received == []


@pytest.mark.parametrize('matrix', PARAM, indirect=True)
def test_roster_api_does_not_offer_server_only_agent(matrix):
    s, j = matrix.get('/api/modes/flat/agents')
    assert s == 200
    assert 'openhands' not in j['available']
    assert 'openhands' not in j['agents']


@pytest.mark.parametrize('matrix', PARAM, indirect=True)
def test_agent_list_reports_swarm_flag(matrix):
    s, agents = matrix.get('/api/agents')
    assert s == 200
    by_name = {a['name']: a for a in agents}
    assert by_name['openhands']['swarm'] is False
    assert by_name['architect']['swarm'] is True
