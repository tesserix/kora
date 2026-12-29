import { beforeEach, expect, jest, test } from '@jest/globals';
import { fetch } from 'expo/fetch';
import { session } from '../auth-client';
import { buildManagerRequest, loadTravelProfile, saveTravelProfile, askTripManager, initialPreferences, applyReviewedPlan } from '../trip-manager';
import { createTrip } from '../trips';
jest.mock('@react-native-async-storage/async-storage', () => ({getItem:jest.fn(async (key: string)=>key.startsWith('kora.ai-consent.') ? 'allowed' : null),setItem:jest.fn(async()=>{})}));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('../auth-client', () => ({ API_BASE: 'https://roamie-api.tesserix.app', session: {current: jest.fn(() => ({sub:'alice'})), accessToken: jest.fn(async () => 'test-token'), clear: jest.fn(async () => {})} }));
const trip = createTrip({title:'Sydney',destination:'Sydney',startDate:'2026-10-01',endDate:'2026-10-02',currency:'AUD',budgetMinor:0,diet:'vegan',interests:'Gardens',travellers:1});
const saved = {trip_id:trip.id,revision:'r1',preferences:initialPreferences(trip,'en')};
const reply = {manager_id:'trip-manager-test',profile_revision:'r1',review_run_ids:['pre','post'],response:{status:'no_matches',specialist:'food',recommendations:[],limitations:['No verified matches'],exchange_comparisons:[]}};
const respond = (data: unknown, status = 200) => jest.mocked(fetch).mockResolvedValueOnce({ok:status < 400,status,json:async () => data} as Awaited<ReturnType<typeof fetch>>);
beforeEach(() => { jest.clearAllMocks(); jest.mocked(session.current).mockReturnValue({sub:'alice'} as ReturnType<typeof session.current>); });
test('deduplicates dietary requirements irrespective of case', () => {
 const family = createTrip({...trip, diet:'vegetarian', travellers:3, preferences:{styles:['Family'],adults:2,children:1,luggage:2,foodPreferences:['Vegetarian','No beef']}});
 expect(initialPreferences(family,'en').diets).toEqual(['vegetarian','no beef']);
});
test('loads and saves the customer profile with optimistic revision protection', async () => {
 respond(saved); expect(await loadTravelProfile(trip.id)).toEqual(saved);
 expect(jest.mocked(fetch).mock.calls[0][1]).toMatchObject({method:'GET',headers:{Authorization:'Bearer test-token'}});
 respond(saved); await saveTravelProfile(trip.id,saved.preferences,'r1');
 expect(JSON.parse(String(jest.mocked(fetch).mock.calls[1][1]?.body))).toEqual({expected_revision:'r1',preferences:saved.preferences});
 expect(saved.preferences.budget_minor).toBeNull();
});
test('normalizes dietary requirements in an existing saved profile without changing its revision', async () => {
 respond({...saved,preferences:{...saved.preferences,diets:[' vegetarian ', 'Vegetarian', '', 'No beef']}});
 expect(await loadTravelProfile(trip.id)).toEqual({...saved,preferences:{...saved.preferences,diets:['vegetarian','no beef']}});
});
test('sends only the saved profile reference and request through the API', async () => {
 respond(reply); expect((await askTripManager(saved,'food',{prompt:'Lunch'})).response.status).toBe('no_matches');
 expect(jest.mocked(fetch).mock.calls[0][0]).toBe('https://roamie-api.tesserix.app/v1/trip-manager');
 expect(JSON.parse(String(jest.mocked(fetch).mock.calls[0][1]?.body))).toEqual({profile:{trip_id:trip.id,revision:'r1'},specialist:'food',request:{prompt:'Lunch'}});
});
test('rejects stale or unreviewed results', async () => {
 respond({...reply,profile_revision:'r0'}); await expect(askTripManager(saved,'food',{prompt:'Lunch'})).rejects.toThrow('preferences');
 respond({...reply,review_run_ids:['pre','pre']}); await expect(askTripManager(saved,'food',{prompt:'Lunch'})).rejects.toThrow('review');
});
test('does not turn an unavailable profile service into an empty profile', async () => {
 respond({error:'unavailable',message:'Profile storage is unavailable'},503);
 await expect(loadTravelProfile(trip.id)).rejects.toThrow('Profile storage');
 respond({error:'profile_changed'},409); expect(await loadTravelProfile(trip.id)).toBeNull();
});
test('explains a gateway timeout without losing the saved trip or signing out', async () => {
 jest.mocked(fetch).mockResolvedValueOnce({ok:false,status:504,json:async () => JSON.parse('<html>Gateway timeout</html>')} as Awaited<ReturnType<typeof fetch>>);
 await expect(askTripManager(saved,'trip-planner',{prompt:'Three plans',plan_options:true})).rejects.toThrow('took too long');
 expect(session.clear).not.toHaveBeenCalled();
 expect(saved.revision).toBe('r1');
});
test('stops requests if the account changes during token refresh', async () => {
 jest.mocked(session.accessToken).mockImplementationOnce(async () => { jest.mocked(session.current).mockReturnValue({sub:'bob'} as ReturnType<typeof session.current>); return 'new-token'; });
 await expect(saveTravelProfile(trip.id,saved.preferences,null)).rejects.toThrow('account changed');
 expect(fetch).not.toHaveBeenCalled();
});
test('discards a result when the account changes while the request is running', async () => {
 jest.mocked(fetch).mockImplementationOnce(async () => { jest.mocked(session.current).mockReturnValue({sub:'bob'} as ReturnType<typeof session.current>); return {ok:true,status:200,json:async () => reply} as Awaited<ReturnType<typeof fetch>>; });
 await expect(askTripManager(saved,'food',{prompt:'Lunch'})).rejects.toThrow('account changed');
});

test('rejects incomplete trip comparisons instead of offering duplicate tiers', async () => {
 respond({...reply,response:{...reply.response,specialist:'trip-planner',status:'ok',trip_options:[]}});
 await expect(askTripManager(saved,'trip-planner',{prompt:'Three plans',plan_options:true})).rejects.toThrow('three');
});


test('choosing a reviewed option populates daily plans without inventing prices or coordinates', () => {
 const option = {tier:'budget' as const,label:'Quiet trip',summary:'Museums',accommodation_guidance:'Compare hotels',transport_guidance:'Check transit',budget:{accommodation_minor:2000,food_minor:1000,activities_minor:500,transport_minor:500,contingency_minor:500},days:[{date:'2026-10-01',destination:'Hanoi',stops:[{evidence_id:'museum',time:'09:00',minutes:300,note:'Suggested visit'}]}]};
 const advice = {...reply,response:{...reply.response,status:'ok' as const,specialist:'trip-planner' as const,recommendations:[{id:'museum',name:'Museum',source_url:'https://maps.google.com/place',observed_at:'2026-09-26T00:00:00Z',maps_url:'https://www.google.com/maps/dir/?api=1&destination=21,105',location:{latitude:21,longitude:105},cost_minor:null,currency:null,duration_seconds:null,warnings:[]}]},review_run_ids:['pre','post'] as [string,string]};
 const oneDay={...trip,endDate:'2026-10-01',days:trip.days.slice(0,1)};
 const selected=applyReviewedPlan(oneDay,{option,advice,currency:'AUD',profileRevision:'r1',budgetMinor:71234});
 expect(selected.budgetMinor).toBe(71234);
 expect(selected.days[0].stops[0]).toMatchObject({title:'Museum',costUnknown:true,costMinor:0,minutes:300,place:{lat:21,lng:105}});
 const meal={...option,days:[{...option.days[0],stops:[{...option.days[0].stops[0],kind:'lunch' as const}]}]};
 expect(applyReviewedPlan(oneDay,{option:meal,advice,currency:'AUD',profileRevision:'r1'}).days[0].stops[0].kind).toBe('lunch');
 expect(selected.days[0].destination).toBe('Hanoi');
 expect(selected.notice).toContain('not reviewed');
 expect(oneDay.days[0].stops).toHaveLength(0);
});

test('resolves each stay before sending weather and entry planning details', async () => {
 const first={placeId:'mel',label:'Melbourne, Australia',name:'Melbourne',country:'Australia',countryCode:'AU'};
 const second={placeId:'tok',label:'Tokyo, Japan',name:'Tokyo',country:'Japan',countryCode:'JP'};
 respond([{...first,latitude:-37.8,longitude:145}]);
 respond([{...second,latitude:35.7,longitude:139.7}]);
 const request=await buildManagerRequest({...trip,stays:[{destination:first,days:1},{destination:second,days:1}]},'Plan','trip-planner',new AbortController().signal);
 expect(request.stays).toEqual([
  {destination:first.label,days:1,country:'AU',origin:{latitude:-37.8,longitude:145}},
  {destination:second.label,days:1,country:'JP',origin:{latitude:35.7,longitude:139.7}},
 ]);
 expect(request.destination_country).toBe('AU');
 expect(request.origin).toEqual({latitude:-37.8,longitude:145});
});

test('planning retains saved destination coordinates when search is unavailable', async () => {
 const destination={placeId:'tok',label:'Tokyo, Japan',name:'Tokyo',country:'Japan',countryCode:'JP',latitude:35.7,longitude:139.7};
 jest.mocked(fetch).mockRejectedValueOnce(new Error('Search unavailable'));
 const request=await buildManagerRequest({...trip,stays:[{destination,days:2}]},'Plan','trip-planner',new AbortController().signal);
 expect(request.origin).toEqual({latitude:35.7,longitude:139.7});
 expect(fetch).not.toHaveBeenCalled();
 jest.mocked(fetch).mockReset();
});

test.each([{latitude:91,longitude:139},{latitude:35,longitude:-181},{latitude:NaN,longitude:139}])('planning resolves invalid stored coordinates %p', async coordinates => {
 const destination={placeId:'tok',label:'Tokyo, Japan',name:'Tokyo',country:'Japan',countryCode:'JP',...coordinates};
 jest.mocked(fetch).mockResolvedValueOnce({ok:true,json:async()=>[{...destination,latitude:35.7,longitude:139.7}]} as Awaited<ReturnType<typeof fetch>>);
 const request=await buildManagerRequest({...trip,stays:[{destination,days:2}]},'Plan','trip-planner',new AbortController().signal);
 expect(request.origin).toEqual({latitude:35.7,longitude:139.7});
 expect(fetch).toHaveBeenCalledTimes(1);
});
