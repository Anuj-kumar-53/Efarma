import axios from 'axios';
import NodeCache from 'node-cache';
import WEATHER_CONFIG from '../config/weatherConfig.js';

const WEATHER_CODE_DESCRIPTIONS = {
    0: 'Clear sky',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Fog',
    48: 'Fog',
    51: 'Light drizzle',
    53: 'Moderate drizzle',
    55: 'Dense drizzle',
    56: 'Light freezing drizzle',
    57: 'Dense freezing drizzle',
    61: 'Slight rain',
    63: 'Moderate rain',
    65: 'Heavy rain',
    66: 'Light freezing rain',
    67: 'Heavy freezing rain',
    71: 'Slight snow fall',
    73: 'Moderate snow fall',
    75: 'Heavy snow fall',
    77: 'Snow grains',
    80: 'Slight rain showers',
    81: 'Moderate rain showers',
    82: 'Violent rain showers',
    85: 'Slight snow showers',
    86: 'Heavy snow showers',
    95: 'Thunderstorm',
    96: 'Thunderstorm with slight hail',
    99: 'Thunderstorm with heavy hail'
};

const OPENWEATHER_BASE_URL = 'https://api.openweathermap.org/data/2.5';
const MET_NORWAY_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';
const MET_NORWAY_USER_AGENT = 'eFarmingApp/1.0 (https://efarming-dun.vercel.app)';
const REQUEST_TIMEOUT_MS = 10000;
const OPEN_METEO_COOLDOWN_MS = 15 * 60 * 1000;

const weatherCache = new NodeCache({ stdTTL: 600, checkperiod: 120 });
let openMeteoBlockedUntil = 0;

/**
 * Service for fetching and formatting weather data with caching and multi-provider fallbacks
 * (Open-Meteo -> OpenWeatherMap -> MET Norway) to stay resilient against cloud IP rate limits.
 */
class WeatherService {

    async getCurrentWeather(latitude, longitude) {
        const cacheKey = `current:${latitude.toFixed(2)}:${longitude.toFixed(2)}`;
        const cached = weatherCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        const providers = this.buildProviderOrder([
            { name: 'Open-Meteo', fn: () => this.fetchOpenMeteoCurrent(latitude, longitude) },
            ...(process.env.WEATHER_API_KEY
                ? [{ name: 'OpenWeatherMap', fn: () => this.fetchOpenWeatherCurrent(latitude, longitude) }]
                : []),
            { name: 'MET Norway', fn: () => this.fetchMetNorwayCurrent(latitude, longitude) }
        ]);

        const result = await this.executeWithFallback(providers, 'Failed to fetch weather data');
        weatherCache.set(cacheKey, result, 600);
        return result;
    }

    async getWeatherForecast(latitude, longitude, days = 7) {
        const forecastDays = Math.min(Math.max(parseInt(days, 10) || 7, 1), 16);
        const cacheKey = `forecast:${latitude.toFixed(2)}:${longitude.toFixed(2)}:${forecastDays}`;
        const cached = weatherCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        const providers = this.buildProviderOrder([
            { name: 'Open-Meteo', fn: () => this.fetchOpenMeteoForecast(latitude, longitude, forecastDays) },
            { name: 'MET Norway', fn: () => this.fetchMetNorwayForecast(latitude, longitude, forecastDays) },
            ...(process.env.WEATHER_API_KEY
                ? [{ name: 'OpenWeatherMap', fn: () => this.fetchOpenWeatherForecast(latitude, longitude, forecastDays) }]
                : [])
        ]);

        const result = await this.executeWithFallback(providers, 'Failed to fetch weather forecast');
        weatherCache.set(cacheKey, result, 1800);
        return result;
    }

    buildProviderOrder(providers) {
        if (Date.now() < openMeteoBlockedUntil) {
            return providers.filter((p) => p.name !== 'Open-Meteo');
        }
        return providers;
    }

    async executeWithFallback(providers, fallbackErrorMessage) {
        for (const provider of providers) {
            try {
                return await provider.fn();
            } catch (error) {
                const status = error.response?.status;
                if (provider.name === 'Open-Meteo' && status === 429) {
                    openMeteoBlockedUntil = Date.now() + OPEN_METEO_COOLDOWN_MS;
                }
                console.error(`${provider.name} Weather Error:`, {
                    message: error.message,
                    status,
                    response: error.response?.data
                });
            }
        }
        throw new Error(fallbackErrorMessage);
    }

    async fetchOpenMeteoCurrent(latitude, longitude) {
        const response = await axios.get(
            `${WEATHER_CONFIG.BASE_URL}${WEATHER_CONFIG.ENDPOINTS.CURRENT}`,
            {
                params: {
                    latitude,
                    longitude,
                    current: 'temperature_2m,relative_humidity_2m,is_day,weather_code,wind_speed_10m',
                    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
                    temperature_unit: 'celsius',
                    wind_speed_unit: 'kmh',
                    timezone: 'auto'
                },
                timeout: REQUEST_TIMEOUT_MS
            }
        );
        return this.formatOpenMeteoCurrent(response.data, latitude, longitude);
    }

    async fetchOpenMeteoForecast(latitude, longitude, forecastDays) {
        const response = await axios.get(
            `${WEATHER_CONFIG.BASE_URL}${WEATHER_CONFIG.ENDPOINTS.FORECAST}`,
            {
                params: {
                    latitude,
                    longitude,
                    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
                    temperature_unit: 'celsius',
                    wind_speed_unit: 'kmh',
                    timezone: 'auto',
                    forecast_days: forecastDays
                },
                timeout: REQUEST_TIMEOUT_MS
            }
        );
        return this.formatOpenMeteoForecast(response.data);
    }

    async fetchOpenWeatherCurrent(latitude, longitude) {
        const apiKey = process.env.WEATHER_API_KEY;
        const [currentRes, forecastRes] = await Promise.all([
            axios.get(`${OPENWEATHER_BASE_URL}/weather`, {
                params: { lat: latitude, lon: longitude, appid: apiKey, units: 'metric' },
                timeout: REQUEST_TIMEOUT_MS
            }),
            axios.get(`${OPENWEATHER_BASE_URL}/forecast`, {
                params: { lat: latitude, lon: longitude, appid: apiKey, units: 'metric' },
                timeout: REQUEST_TIMEOUT_MS
            }).catch(() => null)
        ]);

        const data = currentRes.data;
        const weatherItem = data?.weather?.[0];
        if (!data?.main || !weatherItem) {
            throw new Error('Invalid OpenWeatherMap current response');
        }

        const wmoCode = this.mapOpenWeatherToWmo(weatherItem.id);
        const todayDate = new Date((data.dt || Date.now() / 1000) * 1000).toISOString().slice(0, 10);
        const forecastList = forecastRes?.data?.list || [];
        const todaySlots = forecastList.filter((item) => item.dt_txt?.startsWith(todayDate));

        const maxTemp = todaySlots.length
            ? Math.max(data.main.temp_max, ...todaySlots.map((s) => s.main.temp_max))
            : data.main.temp_max;
        const minTemp = todaySlots.length
            ? Math.min(data.main.temp_min, ...todaySlots.map((s) => s.main.temp_min))
            : data.main.temp_min;
        const rainChance = todaySlots.length
            ? Math.round(Math.max(...todaySlots.map((s) => (s.pop ?? 0) * 100)))
            : 0;

        const isDay = data.sys?.sunrise && data.sys?.sunset
            ? data.dt >= data.sys.sunrise && data.dt <= data.sys.sunset
            : true;

        return {
            location: { latitude, longitude },
            current: {
                temperature: Math.round(data.main.temp),
                windspeed: Math.round((data.wind?.speed ?? 0) * 3.6 * 10) / 10,
                weathercode: wmoCode,
                description: this.getWeatherDescription(wmoCode),
                humidity: data.main.humidity,
                isDay,
                time: new Date((data.dt || Date.now() / 1000) * 1000)
            },
            today: {
                maxTemp: Math.round(maxTemp),
                minTemp: Math.round(minTemp),
                precipitationChance: rainChance,
                description: this.getWeatherDescription(wmoCode)
            }
        };
    }

    async fetchOpenWeatherForecast(latitude, longitude, forecastDays) {
        const response = await axios.get(`${OPENWEATHER_BASE_URL}/forecast`, {
            params: {
                lat: latitude,
                lon: longitude,
                appid: process.env.WEATHER_API_KEY,
                units: 'metric'
            },
            timeout: REQUEST_TIMEOUT_MS
        });

        const data = response.data;
        if (!Array.isArray(data?.list) || data.list.length === 0) {
            throw new Error('Invalid OpenWeatherMap forecast response');
        }

        const grouped = new Map();
        for (const entry of data.list) {
            const dateKey = entry.dt_txt?.slice(0, 10) || new Date(entry.dt * 1000).toISOString().slice(0, 10);
            if (!grouped.has(dateKey)) {
                grouped.set(dateKey, []);
            }
            grouped.get(dateKey).push(entry);
        }

        const sunrise = data.city?.sunrise ? new Date(data.city.sunrise * 1000) : new Date();
        const sunset = data.city?.sunset ? new Date(data.city.sunset * 1000) : new Date();

        const forecast = Array.from(grouped.entries())
            .slice(0, forecastDays)
            .map(([dateKey, entries]) => {
                const midday = entries[Math.floor(entries.length / 2)];
                const wmoCode = this.mapOpenWeatherToWmo(midday.weather?.[0]?.id);
                return {
                    date: new Date(dateKey),
                    maxTemp: Math.round(Math.max(...entries.map((e) => e.main.temp_max))),
                    minTemp: Math.round(Math.min(...entries.map((e) => e.main.temp_min))),
                    weathercode: wmoCode,
                    description: this.getWeatherDescription(wmoCode),
                    precipitationChance: Math.round(Math.max(...entries.map((e) => (e.pop ?? 0) * 100))),
                    sunrise,
                    sunset
                };
            });

        return {
            location: {
                latitude: data.city?.coord?.lat ?? latitude,
                longitude: data.city?.coord?.lon ?? longitude
            },
            forecast
        };
    }

    async fetchMetNorwayRaw(latitude, longitude) {
        const response = await axios.get(MET_NORWAY_URL, {
            params: {
                lat: Number(latitude.toFixed(4)),
                lon: Number(longitude.toFixed(4))
            },
            headers: {
                'User-Agent': MET_NORWAY_USER_AGENT
            },
            timeout: REQUEST_TIMEOUT_MS
        });

        const timeseries = response.data?.properties?.timeseries;
        if (!Array.isArray(timeseries) || timeseries.length === 0) {
            throw new Error('Invalid MET Norway response');
        }
        return timeseries;
    }

    async fetchMetNorwayCurrent(latitude, longitude) {
        const timeseries = await this.fetchMetNorwayRaw(latitude, longitude);
        const nowEntry = timeseries[0];
        const details = nowEntry.data?.instant?.details;
        if (!details) {
            throw new Error('Missing current details in MET Norway response');
        }

        const symbolCode =
            nowEntry.data?.next_1_hours?.summary?.symbol_code ||
            nowEntry.data?.next_6_hours?.summary?.symbol_code ||
            'partlycloudy_day';
        const wmoCode = this.mapMetSymbolToWmo(symbolCode);
        const todayKey = nowEntry.time.slice(0, 10);
        const todayEntries = timeseries.filter((entry) => entry.time.startsWith(todayKey));
        const todayTemps = todayEntries
            .map((e) => e.data?.instant?.details?.air_temperature)
            .filter((t) => typeof t === 'number');

        return {
            location: { latitude, longitude },
            current: {
                temperature: Math.round(details.air_temperature),
                windspeed: Math.round((details.wind_speed ?? 0) * 3.6 * 10) / 10,
                weathercode: wmoCode,
                description: this.getWeatherDescription(wmoCode),
                humidity: Math.round(details.relative_humidity ?? 0),
                isDay: !symbolCode.endsWith('_night'),
                time: new Date(nowEntry.time)
            },
            today: {
                maxTemp: Math.round(todayTemps.length ? Math.max(...todayTemps) : details.air_temperature),
                minTemp: Math.round(todayTemps.length ? Math.min(...todayTemps) : details.air_temperature),
                precipitationChance: this.estimateMetRainChance(todayEntries),
                description: this.getWeatherDescription(wmoCode)
            }
        };
    }

    async fetchMetNorwayForecast(latitude, longitude, forecastDays) {
        const timeseries = await this.fetchMetNorwayRaw(latitude, longitude);
        const grouped = new Map();

        for (const entry of timeseries) {
            const dateKey = entry.time.slice(0, 10);
            if (!grouped.has(dateKey)) {
                grouped.set(dateKey, []);
            }
            grouped.get(dateKey).push(entry);
        }

        const forecast = Array.from(grouped.entries())
            .filter(([, entries]) =>
                entries.some((e) => typeof e.data?.instant?.details?.air_temperature === 'number')
            )
            .slice(0, forecastDays)
            .map(([dateKey, entries]) => {
                const temps = entries
                    .map((e) => e.data?.instant?.details?.air_temperature)
                    .filter((t) => typeof t === 'number');
                const midday = entries[Math.floor(entries.length / 2)];
                const symbolCode =
                    midday.data?.next_6_hours?.summary?.symbol_code ||
                    midday.data?.next_1_hours?.summary?.symbol_code ||
                    midday.data?.next_12_hours?.summary?.symbol_code ||
                    'partlycloudy_day';
                const wmoCode = this.mapMetSymbolToWmo(symbolCode);

                return {
                    date: new Date(dateKey),
                    maxTemp: Math.round(Math.max(...temps)),
                    minTemp: Math.round(Math.min(...temps)),
                    weathercode: wmoCode,
                    description: this.getWeatherDescription(wmoCode),
                    precipitationChance: this.estimateMetRainChance(entries),
                    sunrise: new Date(`${dateKey}T06:00:00Z`),
                    sunset: new Date(`${dateKey}T18:00:00Z`)
                };
            });

        return {
            location: { latitude, longitude },
            forecast
        };
    }

    formatOpenMeteoCurrent(data, lat, lon) {
        const current = data?.current;
        const daily = data?.daily;

        if (!current || !daily || !Array.isArray(daily.temperature_2m_max)) {
            throw new Error('Invalid weather data format received');
        }

        const dailyWeatherCode = daily.weather_code?.[0] ?? current.weather_code;

        return {
            location: { latitude: lat, longitude: lon },
            current: {
                temperature: Math.round(current.temperature_2m),
                windspeed: current.wind_speed_10m,
                weathercode: current.weather_code,
                description: this.getWeatherDescription(current.weather_code),
                humidity: current.relative_humidity_2m,
                isDay: current.is_day === 1,
                time: new Date(current.time)
            },
            today: {
                maxTemp: Math.round(daily.temperature_2m_max[0]),
                minTemp: Math.round(daily.temperature_2m_min[0]),
                precipitationChance: daily.precipitation_probability_max?.[0] ?? 0,
                description: this.getWeatherDescription(dailyWeatherCode)
            }
        };
    }

    formatOpenMeteoForecast(data) {
        const daily = data?.daily;
        if (!daily || !Array.isArray(daily.time)) {
            throw new Error('Invalid forecast data format received');
        }

        const forecast = daily.time.map((timeStr, i) => ({
            date: new Date(timeStr),
            maxTemp: Math.round(daily.temperature_2m_max[i]),
            minTemp: Math.round(daily.temperature_2m_min[i]),
            weathercode: daily.weather_code[i],
            description: this.getWeatherDescription(daily.weather_code[i]),
            precipitationChance: daily.precipitation_probability_max?.[i] ?? 0,
            sunrise: new Date(daily.sunrise[i]),
            sunset: new Date(daily.sunset[i])
        }));

        return {
            location: {
                latitude: data.latitude,
                longitude: data.longitude
            },
            forecast
        };
    }

    mapOpenWeatherToWmo(conditionId) {
        if (conditionId >= 200 && conditionId < 300) return 95;
        if (conditionId >= 300 && conditionId < 400) return 53;
        if (conditionId === 500) return 61;
        if (conditionId === 501) return 63;
        if (conditionId >= 502 && conditionId <= 504) return 65;
        if (conditionId === 511) return 66;
        if (conditionId >= 520 && conditionId < 600) return 80;
        if (conditionId >= 600 && conditionId < 700) return 73;
        if (conditionId >= 700 && conditionId < 800) return 45;
        if (conditionId === 800) return 0;
        if (conditionId === 801) return 1;
        if (conditionId === 802) return 2;
        if (conditionId === 803 || conditionId === 804) return 3;
        return 2;
    }

    mapMetSymbolToWmo(symbolCode = '') {
        const base = symbolCode.replace(/_(day|night|polartwilight)$/, '');
        if (base === 'clearsky') return 0;
        if (base === 'fair') return 1;
        if (base === 'partlycloudy') return 2;
        if (base === 'cloudy') return 3;
        if (base === 'fog') return 45;
        if (base.includes('thunder')) return 95;
        if (base.includes('sleet') || base.includes('snow')) return 73;
        if (base.includes('heavyrain')) return 65;
        if (base.includes('lightrain')) return 61;
        if (base.includes('rain')) return 63;
        return 2;
    }

    estimateMetRainChance(entries) {
        let maxChance = 0;
        for (const entry of entries) {
            const precip =
                entry.data?.next_1_hours?.details?.precipitation_amount ??
                entry.data?.next_6_hours?.details?.precipitation_amount ??
                0;
            const symbol =
                entry.data?.next_1_hours?.summary?.symbol_code ||
                entry.data?.next_6_hours?.summary?.symbol_code ||
                '';
            if (precip >= 5) maxChance = Math.max(maxChance, 90);
            else if (precip >= 1) maxChance = Math.max(maxChance, 70);
            else if (precip > 0.1) maxChance = Math.max(maxChance, 50);
            else if (symbol.includes('rain') || symbol.includes('thunder')) maxChance = Math.max(maxChance, 60);
        }
        return maxChance;
    }

    getWeatherDescription(weathercode) {
        return WEATHER_CODE_DESCRIPTIONS[weathercode] || 'Unknown weather condition';
    }
}

export default WeatherService;